const express = require('express');
const router = express.Router();

const { isAuthenticatedUser, authorizeRoles, optionalAuth } = require('../middlewares/auth');

const {
    getSiteConfig,
    updateSiteConfig,
    resetSiteConfig,
} = require('../controllers/siteConfigController');

const {
    getStoreConfig,
    createStoreOrder,
    getStoreOrderGroup,
    getStoreOrders,
    approveStoreOrder,
    cancelStoreOrder,
    trackStoreOrder,
    updateFulfilmentStatus,
    getMyStoreOrders,
    getMyStoreOrderDetail,
} = require('../controllers/storeOrderController');
const {
    validateCouponDocument,
    getCoupons,
    createCoupon,
    updateCoupon,
    deleteCoupon,
} = require('../controllers/couponController');

// Checkout: logged-in buyers get their order linked to the account, guests
// still order without an account (optionalAuth never blocks the request).
router.route('/store/config').get(getStoreConfig);
router.route('/store/orders').post(optionalAuth, createStoreOrder);
router.route('/store/orders/:groupId').get(getStoreOrderGroup);
// Guest tracking by phone, order-id or order-group id (public, no login needed)
router.route('/store/track').get(trackStoreOrder);
// Logged-in user's own store orders (account page)
router.route('/store/my-orders').get(isAuthenticatedUser, getMyStoreOrders);
router.route('/store/orders/detail/:id').get(isAuthenticatedUser, getMyStoreOrderDetail);

// Coupon validation (public/optional account; server-side limits are enforced)
router.route('/coupons/validate').post(optionalAuth, validateCouponDocument);

// Admin coupon management
router.route('/admin/coupons').get(isAuthenticatedUser, authorizeRoles('admin'), getCoupons);
router.route('/admin/coupons').post(isAuthenticatedUser, authorizeRoles('admin'), createCoupon);
router.route('/admin/coupons/:id').put(isAuthenticatedUser, authorizeRoles('admin'), updateCoupon);
router.route('/admin/coupons/:id').delete(isAuthenticatedUser, authorizeRoles('admin'), deleteCoupon);

// Admin: approve, cancel, fulfilment status
router.route('/admin/store/orders').get(isAuthenticatedUser, authorizeRoles('admin'), getStoreOrders);
router.route('/admin/store/orders/:id/status').put(isAuthenticatedUser, authorizeRoles('admin'), updateFulfilmentStatus);
router.route('/admin/store/orders/:id/approve').put(isAuthenticatedUser, authorizeRoles('admin'), approveStoreOrder);
router.route('/admin/store/orders/:id/cancel').put(isAuthenticatedUser, authorizeRoles('admin'), cancelStoreOrder);

// Homepage content (CMS) — public read, admin write
router.route('/siteconfig').get(getSiteConfig);
router.route('/admin/siteconfig').put(isAuthenticatedUser, authorizeRoles('superadmin'), updateSiteConfig);
router.route('/admin/siteconfig/reset').put(isAuthenticatedUser, authorizeRoles('superadmin'), resetSiteConfig);

module.exports = router;
