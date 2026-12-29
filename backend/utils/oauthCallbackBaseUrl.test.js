const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOAuthCallbackBaseUrl } = require('./oauthCallbackBaseUrl');

test('keeps an API origin and removes its trailing slash', () => {
    assert.equal(
        normalizeOAuthCallbackBaseUrl('https://api.nrxtopup.shop/'),
        'https://api.nrxtopup.shop'
    );
});

test('normalizes a provider callback URI to its API origin', () => {
    assert.equal(
        normalizeOAuthCallbackBaseUrl('https://api.nrxtopup.shop/api/v1/auth/google/callback'),
        'https://api.nrxtopup.shop'
    );
});

test('leaves an empty optional value empty', () => {
    assert.equal(normalizeOAuthCallbackBaseUrl(''), '');
});

test('rejects arbitrary paths and non-HTTP URLs', () => {
    assert.throws(
        () => normalizeOAuthCallbackBaseUrl('https://api.nrxtopup.shop/api/v1'),
        /API origin only/
    );
    assert.throws(
        () => normalizeOAuthCallbackBaseUrl('javascript:alert(1)'),
        /HTTP or HTTPS/
    );
});
