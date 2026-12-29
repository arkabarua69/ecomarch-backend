const crypto = require('crypto');

const secret = () => process.env.CONFIG_ENCRYPTION_KEY
    || process.env.JWT_SECRET
    || 'tracking-token-secret-change-in-production';

const sign = (payload) => {
    const encoded = Buffer.from(String(payload), 'utf8').toString('base64url');
    const digest = crypto.createHmac('sha256', secret()).update(encoded).digest('base64url');
    return `${encoded}.${digest}`;
};

const verify = (token, payload) => {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const expected = sign(payload);
    const tokenBuffer = Buffer.from(token);
    const expectedBuffer = Buffer.from(expected);
    return tokenBuffer.length === expectedBuffer.length
        && crypto.timingSafeEqual(tokenBuffer, expectedBuffer);
};

module.exports = { sign, verify };
