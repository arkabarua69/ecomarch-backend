const test = require('node:test');
const assert = require('node:assert/strict');
const { buildManifest } = require('./manifestController');

test('builds manifest icons only from database branding URLs', () => {
    const manifest = buildManifest({
        branding: {
            name: 'GeForce HuB',
            appLogoUrl: '/images/app.png',
            faviconUrl: 'https://cdn.example.test/favicon.png',
            logoUrl: '/images/app.png',
        },
    }, 'https://www.nrxtopup.shop');

    assert.equal(manifest.name, 'GeForce 69');
    assert.deepEqual(manifest.icons, [
        {
            src: 'https://www.nrxtopup.shop/images/app.png',
            sizes: 'any',
            purpose: 'any maskable',
        },
        {
            src: 'https://cdn.example.test/favicon.png',
            sizes: 'any',
            purpose: 'any maskable',
        },
    ]);
});

test('uses the brand fallback without inventing a logo', () => {
    const manifest = buildManifest({}, 'https://www.nrxtopup.shop');
    assert.equal(manifest.name, 'GeForce 69');
    assert.deepEqual(manifest.icons, []);
});
