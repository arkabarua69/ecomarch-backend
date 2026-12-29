const { decrypt } = require('../models/websiteConfigModel');

const decryptOAuthCredentials = (settings = {}) => ({
    ...settings,
    googleClientSecret: decrypt(settings.googleClientSecret),
    facebookAppSecret: decrypt(settings.facebookAppSecret),
    discordClientSecret: decrypt(settings.discordClientSecret),
});

module.exports = { decryptOAuthCredentials };
