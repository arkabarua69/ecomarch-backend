const crypto = require('crypto');

const TOKEN_COOKIE = 'csrf_token';
const TOKEN_HEADER = 'x-csrf-token';

const isHttps = (req) => Boolean(
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
);

exports.issueCsrfToken = (req, res) => {
    let token = req.cookies && req.cookies[TOKEN_COOKIE];
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
        token = crypto.randomBytes(32).toString('hex');
    }
    res.cookie(TOKEN_COOKIE, token, {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production' && isHttps(req),
        sameSite: isHttps(req) ? 'none' : 'lax',
        maxAge: 2 * 60 * 60 * 1000,
        path: '/',
    });
    return res.status(200).json({ success: true, csrfToken: token });
};

exports.requireCsrf = (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

    // Guest checkout is an intentionally public order-creation endpoint.
    // It requires idempotency and server-side validation, not a session CSRF cookie.
    const requestUrl = String(req.originalUrl || req.url || req.path || '').split('?')[0];
    if (req.method === 'POST' && (req.path === '/store/orders' || requestUrl.endsWith('/api/v1/store/orders') || requestUrl.endsWith('/store/orders'))) return next();
    if (req.method === 'POST' && (req.path === '/coupons/validate' || requestUrl.endsWith('/api/v1/coupons/validate') || requestUrl.endsWith('/coupons/validate'))) return next();

    const cookieToken = req.cookies && req.cookies[TOKEN_COOKIE];
    const headerToken = String(req.headers[TOKEN_HEADER] || '').trim();
    if (
        !cookieToken ||
        !headerToken ||
        cookieToken.length !== 64 ||
        headerToken.length !== 64 ||
        !/^[a-f0-9]{64}$/i.test(cookieToken) ||
        !/^[a-f0-9]{64}$/i.test(headerToken) ||
        !crypto.timingSafeEqual(Buffer.from(cookieToken, 'hex'), Buffer.from(headerToken, 'hex'))
    ) {
        return res.status(403).json({ success: false, message: 'Invalid CSRF token.' });
    }
    return next();
};
