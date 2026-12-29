const express = require('express');
const router = express.Router();
const { isAuthenticatedUser } = require('../middlewares/auth');
const {
    getNotifications,
    markNotificationRead,
    markAllNotificationsRead,
} = require('../controllers/notificationController');

router.get('/notifications', isAuthenticatedUser, getNotifications);
router.put('/notifications/read-all', isAuthenticatedUser, markAllNotificationsRead);
router.put('/notifications/:id/read', isAuthenticatedUser, markNotificationRead);

module.exports = router;
