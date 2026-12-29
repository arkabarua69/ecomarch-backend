const express = require('express');
const router = express.Router();

const { isAuthenticatedUser, authorizeRoles } = require('../middlewares/auth');
const {
    getWebsiteConfig,
    updateWebsiteConfig,
    resetWebsiteConfig,
    getConfigChangeLog,
    getPublicConfig,
    exportConfig,
    importConfig,
    testDiscordWebhook,
} = require('../controllers/websiteConfigController');
const { getSocialCallbackUrls } = require('../controllers/oauthController');

// Public route - get non-sensitive configuration
router.route('/websiteconfig/public').get(getPublicConfig);

// Admin routes
router.route('/admin/websiteconfig').get(isAuthenticatedUser, authorizeRoles('superadmin'), getWebsiteConfig);
router.route('/admin/websiteconfig').put(isAuthenticatedUser, authorizeRoles('superadmin'), updateWebsiteConfig);
router.route('/admin/websiteconfig/reset').put(isAuthenticatedUser, authorizeRoles('superadmin'), resetWebsiteConfig);
router.route('/admin/websiteconfig/changelog').get(isAuthenticatedUser, authorizeRoles('superadmin'), getConfigChangeLog);
router.route('/admin/websiteconfig/export').get(isAuthenticatedUser, authorizeRoles('superadmin'), exportConfig);
router.route('/admin/websiteconfig/import').post(isAuthenticatedUser, authorizeRoles('superadmin'), importConfig);

// Social login — exact redirect URIs to register with each provider
router.route('/admin/sociallogin/callback-urls').get(isAuthenticatedUser, authorizeRoles('superadmin'), getSocialCallbackUrls);

// Discord notifications — verify the webhook
router.route('/admin/discord/test').post(isAuthenticatedUser, authorizeRoles('superadmin'), testDiscordWebhook);

module.exports = router;