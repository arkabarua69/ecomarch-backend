const express = require('express');
const { isAuthenticatedUser, authorizeRoles } = require('../middlewares/auth');
const { getStatus, testConnection, syncNow, syncDryRun } = require('../controllers/businessKoroController');

const router = express.Router();

router.route('/admin/business-koro/status').get(isAuthenticatedUser, authorizeRoles('superadmin'), getStatus);
router.route('/admin/business-koro/test').post(isAuthenticatedUser, authorizeRoles('superadmin'), testConnection);
router.route('/admin/business-koro/sync').post(isAuthenticatedUser, authorizeRoles('superadmin'), syncNow);
router.route('/admin/business-koro/sync/dry-run').post(isAuthenticatedUser, authorizeRoles('superadmin'), syncDryRun);

module.exports = router;
