process.env.CONFIG_ENCRYPTION_KEY = 'oauth-credential-test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebsiteConfig = require('../models/websiteConfigModel');
const { decryptOAuthCredentials } = require('./oauthCredentials');

test('decrypts provider secrets before the OAuth token exchange', () => {
    const encryptedGoogleSecret = WebsiteConfig.encrypt('google-test-secret');
    const settings = { googleClientSecret: encryptedGoogleSecret };

    const credentials = decryptOAuthCredentials(settings);

    assert.equal(credentials.googleClientSecret, 'google-test-secret');
    assert.equal(settings.googleClientSecret, encryptedGoogleSecret);
});

test('keeps already-plain credentials compatible', () => {
    assert.equal(
        decryptOAuthCredentials({ discordClientSecret: 'plain-test-secret' }).discordClientSecret,
        'plain-test-secret'
    );
});
