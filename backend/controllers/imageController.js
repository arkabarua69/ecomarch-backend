const net = require('net');
const ErrorHandler = require('../utils/errorHandler');
const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const { createAsset, getAsset, listAssets } = require('../models/imageAssetModel');
const { detectImageMime } = require('../utils/fileMagic');

const ALLOWED_IMAGE_MIME = /^image\/(jpeg|png|gif|webp)$/i;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

const isPrivateHostname = (hostname) => {
    if (!hostname) return true;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return true;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true;
    return false;
};

const decodeDataUri = (value) => {
    const match = String(value).match(/^data:(image\/[^;]+);base64,(.+)$/is);
    if (!match) return null;
    const mimeType = match[1].toLowerCase();
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    return { mimeType, buffer };
};

const fetchExternalImage = async (url) => {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || isPrivateHostname(parsed.hostname)) {
        throw new ErrorHandler('Only public HTTP image URLs are allowed', 400);
    }
    if (net.isIP(parsed.hostname)) {
        throw new ErrorHandler('IP-address image URLs are not allowed', 400);
    }

    const response = await fetch(parsed.toString(), { redirect: 'follow', headers: { 'User-Agent': 'TechBazar image import/1.0' } });
    if (!response.ok) throw new ErrorHandler('Could not download the image URL', 502);
    const mimeType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME.test(mimeType)) throw new ErrorHandler('URL does not point to a supported image', 415);
    const buffer = Buffer.from(await response.arrayBuffer());
    return { mimeType, buffer };
};

exports.uploadImage = asyncErrorHandler(async (req, res, next) => {
    let filename = '';
    let mimeType = '';
    let buffer = null;

    const uploadedFile = req.files?.image;
    if (uploadedFile) {
        filename = uploadedFile.name || '';
        mimeType = String(uploadedFile.mimetype || '').toLowerCase();
        buffer = uploadedFile.data;
    } else if (req.body?.image) {
        const image = String(req.body.image).trim();
        if (/^https?:\/\//i.test(image)) {
            const fetched = await fetchExternalImage(image);
            mimeType = fetched.mimeType;
            buffer = fetched.buffer;
            filename = new URL(image).pathname.split('/').pop() || 'image';
        } else {
            const decoded = decodeDataUri(image);
            if (!decoded) return next(new ErrorHandler('Invalid image data', 400));
            mimeType = decoded.mimeType;
            buffer = decoded.buffer;
            filename = String(req.body.name || 'image');
        }
    } else {
        return next(new ErrorHandler('No image data received', 400));
    }

    if (!ALLOWED_IMAGE_MIME.test(mimeType)) return next(new ErrorHandler('Unsupported image type', 415));
    if (!buffer || buffer.length === 0) return next(new ErrorHandler('Image is empty', 400));
    if (buffer.length > MAX_IMAGE_BYTES) return next(new ErrorHandler('Image exceeds 32 MB', 413));
    const detectedMime = detectImageMime(buffer);
    if (!detectedMime || detectedMime !== mimeType) {
        return next(new ErrorHandler('Image content does not match its declared type', 415));
    }

    const id = await createAsset({ filename, mimeType, data: buffer });
    res.status(201).json({ success: true, id, url: `/api/v1/images/${id}` });
});

exports.getImage = asyncErrorHandler(async (req, res, next) => {
    const asset = await getAsset(req.params.id);
    if (!asset) return next(new ErrorHandler('Image not found', 404));
    res.set({
        'Content-Type': asset.mime_type,
        'Content-Length': asset.data.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
    });

    res.status(200).send(asset.data);
});

exports.listImages = asyncErrorHandler(async (req, res) => {
    const images = await listAssets({ limit: req.query.limit });
    res.status(200).json({
        success: true,
        images: images.map((image) => ({
            id: image.id,
            filename: image.filename,
            mimeType: image.mime_type,
            createdAt: image.created_at,
            url: `/api/v1/images/${image.id}`,
        })),
    });
});
