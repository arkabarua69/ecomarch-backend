const net = require('net');
const { createAsset } = require('../models/imageAssetModel');

const { detectImageMime } = require('./fileMagic');
const ALLOWED_IMAGE_MIME = /^image\/(jpeg|png|gif|webp)$/i;
const apiOrigin = String(process.env.PUBLIC_API_ORIGIN || '').trim().replace(/\/+$/, '');
const imageUrl = (id) => `${apiOrigin}/api/v1/images/${id}`;

const decodeDataUri = (value) => {
    const match = String(value).match(/^data:(image\/[^;]+);base64,(.+)$/is);
    if (!match) return null;
    return { mimeType: match[1].toLowerCase(), buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64') };
};

const isPrivateHostname = (hostname) => {
    if (!hostname) return true;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return true;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true;
    return false;
};

const storeImageUrl = async (url, filename = 'image') => {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || isPrivateHostname(parsed.hostname) || net.isIP(parsed.hostname)) {
        throw new Error('Only public HTTP image URLs can be imported');
    }
    const response = await fetch(parsed.toString(), { redirect: 'follow', headers: { 'User-Agent': 'TechBazar image import/1.0' } });
    if (!response.ok) throw new Error('Could not download image URL');
    const mimeType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME.test(mimeType)) throw new Error('URL does not point to a supported image');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 32 * 1024 * 1024) throw new Error('Image is empty or exceeds 32 MB');
    const detectedMime = detectImageMime(buffer);
    if (!detectedMime || detectedMime !== mimeType) throw new Error('Image content does not match its declared type');
    const id = await createAsset({ filename, mimeType, data: buffer });
    return imageUrl(id);
};

const storeImageData = async (value, filename = 'image') => {
    const decoded = decodeDataUri(value);
    if (!decoded || !ALLOWED_IMAGE_MIME.test(decoded.mimeType)) throw new Error('Invalid image data');
    if (!decoded.buffer.length || decoded.buffer.length > 32 * 1024 * 1024) throw new Error('Image is empty or exceeds 32 MB');
    const id = await createAsset({ filename, mimeType: decoded.mimeType, data: decoded.buffer });
    return imageUrl(id);
};

module.exports = { storeImageUrl, storeImageData };
