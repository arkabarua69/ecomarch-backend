const nodeBuffer = require('buffer');
if (!nodeBuffer.SlowBuffer) nodeBuffer.SlowBuffer = Buffer;
if (!Buffer.SlowBuffer) Buffer.SlowBuffer = Buffer;

require('dotenv').config({ path: require('path').join(__dirname, 'backend', 'config', 'config.env') });

const path = require('path');
const express = require('express');
const app = require('./backend/app');
const connectDatabase = require('./backend/config/database');
const jwt = require('jsonwebtoken');
const User = require('./backend/models/userModel');
const PORT = process.env.PORT || 4000;
const serveFrontend = process.env.SERVE_FRONTEND !== 'false';
// UncaughtException Error
process.on('uncaughtException', (err) => {
    console.log(`Error: ${err.message}`);
    process.exit(1);
});
connectDatabase().catch((error) => {
    console.error(`Database connection FAILED: ${error.message}`);
    process.exit(1);
});
// deployment
const rootDir = path.resolve();
if (process.env.NODE_ENV === 'production' && serveFrontend) {
    const { isCrawler, renderOgHtml } = require('./backend/utils/ogMeta');
    app.use(express.static(path.join(rootDir, '/frontend/build')))
    app.get('*', async (req, res) => {
        // Never let the SPA fallback swallow unmatched API routes — return a
        // real JSON 404 so client-side errors surface instead of HTML.
        if (req.path.startsWith('/api')) {
            return res.status(404).json({ success: false, message: `API route not found: ${req.method} ${req.path}` });
        }
        if (req.path === '/admin' || req.path.startsWith('/admin/')) {
            const cookieToken = req.cookies && req.cookies.token;
            const authorization = String(req.headers.authorization || '');
            const bearerToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
            const token = cookieToken || bearerToken;
            if (!token) {
                return res.status(401).json({ success: false, message: 'Please Login to Access this resource' });
            }
            try {
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                const user = await User.findById(decoded.id);
                if (!user) {
                    return res.status(401).json({ success: false, message: 'User account has been deleted or deactivated' });
                }
                if (!['admin', 'superadmin', 'manager'].includes(user.role)) {
                    return res.status(403).json({ success: false, message: `Role: ${user.role} is not allowed` });
                }
            } catch (error) {
                return res.status(401).json({ success: false, message: 'Invalid or expired authentication token' });
            }
        }
        // Social crawlers don't run JS — serve the document with OG/Twitter
        // meta tags injected so shared links show the uploaded preview image.
        if (isCrawler(req.get('user-agent'))) {
            try {
                const origin = `${req.protocol}://${req.get('host')}`;
                const html = await renderOgHtml({ pathname: req.path, origin });
                return res.status(200).type('html').send(html);
            } catch {
                // Fall through to the normal SPA document on any error.
            }
        }
        res.sendFile(path.resolve(rootDir, 'frontend', 'build', 'index.html'))
    });
} else {
    app.get('/', (req, res) => {
        res.json({
            success: true,
            service: 'GeForce 69 API',
            environment: process.env.NODE_ENV || 'development',
        });
    });
}
const server = app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`)

    const runScheduledBusinessKoroSync = async () => {
        try {
            const WebsiteConfig = require('./backend/models/websiteConfigModel');
            const config = await WebsiteConfig.getCurrentConfig();
            if (!config.businessKoro?.enabled || !config.businessKoro?.apiKey) return;

            const intervalHours = Number(config.businessKoro.syncIntervalHours) || 6;
            const nextSyncAt = config.businessKoro.nextSyncAt ? new Date(config.businessKoro.nextSyncAt).getTime() : 0;
            if (nextSyncAt && Date.now() < nextSyncAt) return;

            const { syncProducts } = require('./backend/controllers/businessKoroController');
            await syncProducts();
        } catch (error) {
            console.error('[business-koro] scheduled sync failed:', error.message);
        }
    };

    setInterval(runScheduledBusinessKoroSync, 15 * 60 * 1000);
    setTimeout(runScheduledBusinessKoroSync, 30 * 1000);
});
// Unhandled Promise Rejection
process.on('unhandledRejection', (err) => {
    console.log(`Error: ${err.message}`);
    server.close(() => {
        process.exit(1);
    });
});
