const express = require('express');
const { isAuthenticatedUser, authorizeRoles } = require('../middlewares/auth');
const { uploadImage, getImage, listImages } = require('../controllers/imageController');

const router = express.Router();

router.route('/images/:id').get(getImage);
router.route('/admin/images/upload').post(isAuthenticatedUser, authorizeRoles('admin'), uploadImage);
router.route('/admin/images').get(isAuthenticatedUser, authorizeRoles('admin'), listImages);

module.exports = router;
