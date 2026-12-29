const SiteConfig = require('../models/siteConfigModel');
const { DEFAULT_CONFIG } = require('../models/siteConfigModel');
const { cacheGet } = require('../utils/redis');
const replaceLegacyBrand = (value) => String(value ?? '').replace(/GeForce\s+HuB|GeForce\s+Hub/gi, 'GeForce 69');

const resolveIconUrl = (value, baseUrl) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
        const url = new URL(raw, baseUrl);
        return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
    } catch {
        return '';
    }
};

const buildManifest = (config = {}, baseUrl = '') => {
    const branding = config.branding || {};
    const name = replaceLegacyBrand(branding.name).trim() || 'GeForce 69';
    const iconSources = [
        branding.appLogoUrl,
        branding.favIcon,
        branding.favicon,
        branding.faviconUrl,
        branding.logo,
        branding.logoUrl,
        branding.footerLogoUrl,
        branding.splashLogoUrl,
        config.appLogoUrl,
        config.favIcon,
        config.favicon,
        config.logo,
        config.logoUrl,
    ];
    const icons = [...new Set(iconSources
        .map((source) => resolveIconUrl(source, baseUrl))
        .filter(Boolean))]
        .map((src) => ({ src, sizes: 'any', purpose: 'any maskable' }));

    return {
        id: '/',
        name,
        short_name: name.slice(0, 32),
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: config.theme?.colorBg || '#ffffff',
        theme_color: config.theme?.colorAccent || '#01bc17',
        icons,
    };
};

const serveManifest = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let config;
    try {
        const document = await SiteConfig.findOne().sort('-updatedAt');
        config = document && typeof document.toObject === 'function' ? document.toObject() : document;
    } catch (error) {
        console.error('[manifest] Database lookup failed', {
            name: error.name,
            code: error.code,
        });
    }
    if (!config) {
        try {
            const cached = await cacheGet('site-config:public');
            config = cached?.config || null;
        } catch (cacheError) {
            console.error('[manifest] Cached config lookup failed', {
                name: cacheError.name,
                code: cacheError.code,
            });
        }
    }

    const fallbackConfig = config || DEFAULT_CONFIG;
    const baseUrl = process.env.PUBLIC_FRONTEND_URL ||
        process.env.FRONTEND_URL ||
        `${req.protocol}://${req.get('host')}`;

    return res
        .type('application/manifest+json')
        .status(200)
        .json(buildManifest(fallbackConfig, baseUrl));
};

module.exports = { serveManifest, buildManifest };
