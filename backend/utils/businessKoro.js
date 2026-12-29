const WebsiteConfig = require('../models/websiteConfigModel');

const DEFAULT_ORIGIN = 'https://api.businesskoro.com/api/v1/storefront';

const getConfig = async () => {
    const config = await WebsiteConfig.getCurrentConfig();
    const businessKoro = config.businessKoro || {};
    return {
        ...businessKoro,
        apiKey: String(businessKoro.apiKey || process.env.BUSINESS_KORO_API_KEY || '').trim(),
        domain: String(businessKoro.domain || process.env.BUSINESS_KORO_DOMAIN || '').trim(),
    };
};

const getApiKey = async () => {
    const config = await getConfig();
    return String(config.apiKey || process.env.BUSINESS_KORO_API_KEY || '').trim();
};

const request = async (path, options = {}) => {
    const config = await getConfig();
    const apiKey = String(config.apiKey || process.env.BUSINESS_KORO_API_KEY || '').trim();
    if (!apiKey) throw new Error('Business Koro API key is not configured');

    const origin = String(config.apiOrigin || DEFAULT_ORIGIN).replace(/\/+$/, '');
    const headers = {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        ...(options.headers || {}),
    };
    if (config.domain) headers['x-domain'] = String(config.domain).trim();

    const response = await fetch(`${origin}${path}`, { ...options, headers });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { success: false, message: text }; }

    if (!response.ok) {
        const error = new Error(data.message || `Business Koro request failed (${response.status})`);
        error.status = response.status;
        error.data = data;
        throw error;
    }
    return data;
};

const calculatePrice = (product, config) => {
    const cost = Number(product.costPrice) || 0;
    const packaging = Number(product.packagingCost) || 0;
    const minimum = cost + packaging;
    let price;

    if (config.marginMode === 'fixed') {
        price = cost + Number(config.fixedMargin || 0);
    } else if (config.marginMode === 'percent') {
        price = cost + (cost * Number(config.percentMargin || 0) / 100);
    } else {
        price = Number(product.suggestedPrice) || minimum;
    }

    price = Math.ceil(Number(price) || minimum);
    return Math.max(price, minimum);
};

const slugify = (value) => String(value || 'product')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, '-');

const placeOrder = (payload) => request('/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
});

module.exports = { DEFAULT_ORIGIN, getConfig, getApiKey, request, placeOrder, calculatePrice, slugify };
