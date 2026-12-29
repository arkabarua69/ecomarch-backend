const MAGIC_TYPES = [
    { mime: 'image/jpeg', match: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { mime: 'image/png', match: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) },
    { mime: 'image/gif', match: (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString('ascii')) },
    { mime: 'image/webp', match: (b) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];

const detectImageMime = (buffer) => {
    if (!Buffer.isBuffer(buffer)) return null;
    return MAGIC_TYPES.find((entry) => entry.match(buffer))?.mime || null;
};

module.exports = { detectImageMime };
