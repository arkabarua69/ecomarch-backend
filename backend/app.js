const nodeBuffer = require('buffer');
if (!nodeBuffer.SlowBuffer) nodeBuffer.SlowBuffer = Buffer;
if (!Buffer.SlowBuffer) Buffer.SlowBuffer = Buffer;

const express = require('express');
const bodyParser = require('body-parser');
const cookieParser = require('cookie-parser');
const fileUpload = require('express-fileupload');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const errorMiddleware = require('./middlewares/error');
const app = express();
// Behind Render/Vercel/nginx the request arrives over http from the proxy's
// point of view — trust the first hop so req.protocol / req.secure (and the
// auth cookie's Secure flag) reflect the real client connection.
app.set('trust proxy', 1);

app.disable('x-powered-by');
app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    hsts: process.env.NODE_ENV === 'production'
        ? { maxAge: 31536000, includeSubDomains: true, preload: true }
        : false,
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            frameAncestors: ["'none'"],
            objectSrc: ["'none'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
            fontSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'", 'https:'],
            workerSrc: ["'self'", 'blob:'],
        },
    },
}));

const { getRateLimitStore, pingRedis, invalidateCache } = require('./utils/redis');

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: getRateLimitStore('api'),
    skip: (req) => {
        const path = String(req.path || req.originalUrl || '').split('?')[0];
        return path.startsWith('/api/v1/admin') ||
            path.startsWith('/admin') ||
            (req.method === 'GET' && (/^\/api\/v1\/products(?:\/|$)/.test(path) || /^\/products(?:\/|$)/.test(path)));
    },
});
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: getRateLimitStore('auth'),
    message: { success: false, message: 'Too many authentication attempts. Please try again later.' },
});
const passwordResetLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: getRateLimitStore('reset'),
    message: { success: false, message: 'Too many password-reset requests. Please try again later.' },
});
const publicActionLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: getRateLimitStore('public'),
    message: { success: false, message: 'Too many requests. Please try again later.' },
});

app.use('/api/v1', apiLimiter);
app.use('/api/v1/login', authLimiter);
app.use('/api/v1/register', authLimiter);
app.use('/api/v1/password/forgot', passwordResetLimiter);
app.use('/api/v1/password/reset', authLimiter);
app.use('/api/v1/chat', publicActionLimiter);
app.use('/api/v1/store/track', publicActionLimiter);

const configuredOrigins = String(
    process.env.ALLOWED_ORIGINS ||
    process.env.FRONTEND_URL ||
    process.env.CLIENT_URL ||
    ''
).split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);

if (configuredOrigins.some((origin) => origin === '*')) {
    throw new Error('Wildcard CORS origins are forbidden');
}

const allowedOrigins = new Set(configuredOrigins);

if (process.env.NODE_ENV !== 'production') {
    allowedOrigins.add('http://localhost:3000');
    allowedOrigins.add('http://127.0.0.1:3000');
}

if (process.env.NODE_ENV === 'production' && allowedOrigins.size === 0) {
    throw new Error('ALLOWED_ORIGINS must contain the production frontend origin(s)');
}

app.use((req, res, next) => {
    const origin = String(req.headers.origin || '').replace(/\/+$/, '');
    if (!origin) return next();

    if (!allowedOrigins.has(origin)) {
        return res.status(403).json({
            success: false,
            message: 'Origin is not allowed by CORS policy.',
        });
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');

    if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Accept,X-Requested-With,X-CSRF-Token,X-Idempotency-Key');
        res.setHeader('Access-Control-Max-Age', '86400');
        return res.status(204).end();
    }

    return next();
});

app.use((req, res, next) => {
    const isPrivateApi =
        req.path.startsWith('/api/v1/admin') ||
        /^\/api\/v1\/(login|logout|register|password|me|addresses|notifications)/.test(req.path);
    if (isPrivateApi) res.set('Cache-Control', 'no-store, private');
    return next();
});

// config
if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config({ path: require('path').join(__dirname, 'config', 'config.env') });
}
// Increase body size limits — base64-encoded images can be several MB
// (a 5 MB image becomes ~6.8 MB as base64)
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(bodyParser.urlencoded({ extended: true, limit: '2mb' }));
app.use(fileUpload({ limits: { fileSize: 10 * 1024 * 1024 } }));
const { issueCsrfToken, requireCsrf } = require('./middlewares/csrf');
const { logAdminAction } = require('./utils/adminAudit');
const { isAuthenticatedUser } = require('./middlewares/auth');

app.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, status: 'ok' });
});

app.get('/ready', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const { getPool } = require('./config/mysql');
        await getPool().query('SELECT 1');
        const redis = await pingRedis();
        if (!redis.ok) {
            return res.status(503).json({ success: false, status: 'not-ready' });
        }
        return res.status(200).json({ success: true, status: 'ready' });
    } catch (_) {
        return res.status(503).json({ success: false, status: 'not-ready' });
    }
});

app.get('/manifest.webmanifest', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('application/manifest+json');
    try {
        const SiteConfig = require('./models/siteConfigModel');
        const { DEFAULT_CONFIG } = SiteConfig;
        const doc = await SiteConfig.findOne().sort('-updatedAt');
        const branding = doc?.branding
            ? { ...DEFAULT_CONFIG.branding, ...(doc.toObject().branding || {}) }
            : DEFAULT_CONFIG.branding;
        const seo = doc?.seo
            ? { ...DEFAULT_CONFIG.seo, ...(doc.toObject().seo || {}) }
            : DEFAULT_CONFIG.seo;
        const name = String(branding.name || DEFAULT_CONFIG.branding.name).trim();
        const iconUrl = String(
            branding.appLogoUrl ||
            branding.faviconUrl ||
            branding.splashLogoUrl ||
            branding.logoUrl ||
            ''
        ).trim();
        const icons = iconUrl ? [
            { src: iconUrl, type: 'image/png', sizes: '192x192', purpose: 'any' },
            { src: iconUrl, type: 'image/png', sizes: '512x512', purpose: 'any maskable' },
        ] : [];
        return res.status(200).json({
            short_name: name,
            name: `${name} — ${seo.siteTitle || 'Online Shopping'}`,
            description: seo.description || DEFAULT_CONFIG.seo.description,
            icons,
            start_url: '/',
            scope: '/',
            display: 'standalone',
            orientation: 'portrait',
            theme_color: '#0f172a',
            background_color: '#ffffff',
            lang: 'en',
        });
    } catch (_) {
        return res.status(200).json({
            short_name: 'Store',
            name: 'Store — Online Shopping',
            description: 'Online shopping app',
            icons: [],
            start_url: '/',
            scope: '/',
            display: 'standalone',
            orientation: 'portrait',
            theme_color: '#0f172a',
            background_color: '#ffffff',
            lang: 'en',
        });
    }
});

app.get('/api/v1/csrf-token', issueCsrfToken);
// Defense in depth: every /api/v1/admin/* route requires a valid session here,
// even if an individual route middleware is ever omitted. Individual routes
// still apply the exact role/permission check with authorizeRoles().
app.use('/api/v1/admin', isAuthenticatedUser);
app.use('/api/v1', (req, res, next) => {
    if (req.method === 'POST'
        && (String(req.path || '').endsWith('/store/orders')
            || String(req.path || '').endsWith('/coupons/validate'))) return next();
    return requireCsrf(req, res, next);
});
app.use('/api/v1', (req, res, next) => {
    if (!req.path.startsWith('/admin') || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        return next();
    }
    res.on('finish', () => {
        logAdminAction(req, res);
    });
    return next();
});
const user = require('./routes/userRoute');
const product = require('./routes/productRoute');
const order = require('./routes/orderRoute');
const siteconfig = require('./routes/storefrontRoute');
const chat = require('./routes/chatRoute');
const ticket = require('./routes/ticketRoute');
const websiteConfig = require('./routes/websiteConfigRoute');
const images = require('./routes/imageRoute');
const databaseRoute = require('./routes/databaseRoute');
const notificationRoute = require('./routes/notificationRoute');
const businessKoroRoute = require('./routes/businessKoroRoute');
const { serveOgPage } = require('./controllers/ogController');
const { isCrawler, renderOgHtml } = require('./utils/ogMeta');

// Social crawlers hitting a *document* path (e.g. /product/:id) get the HTML
// document with Open Graph tags injected. API routes are never touched.
// On Vercel this is reached through the crawler rewrite in vercel.json.
app.use(async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api')) return next();
    // Never intercept static assets (js/css/images/manifest) — only documents.
    if (/\.[a-z0-9]{2,5}$/i.test(req.path)) return next();
    if (!isCrawler(req.get('user-agent'))) return next();
    try {
        const origin = `${req.protocol}://${req.get('host')}`;
        const html = await renderOgHtml({ pathname: req.path, origin });
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.set('Cache-Control', 'public, max-age=300');
        return res.status(200).send(html);
    } catch {
        return next();
    }
});

app.use('/api/v1', user);
app.use('/api/v1', product);
app.use('/api/v1', order);
app.use('/api/v1', siteconfig);
app.use('/api/v1', chat);
app.use('/api/v1', ticket);
app.use('/api/v1', websiteConfig);
app.use('/api/v1', images);
app.use('/api/v1', databaseRoute);
app.use('/api/v1', notificationRoute);
app.use('/api/v1', businessKoroRoute);
// Social-crawler document with Open Graph tags (see backend/utils/ogMeta.js).
// /api/index is a safety-net target for the Vercel crawler rewrite in case the
// platform passes the rewritten destination path instead of the original one.
app.get(['/api/og', '/api/index'], serveOgPage);
// error middleware
app.use(errorMiddleware);
module.exports = app;
