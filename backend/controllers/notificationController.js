const Notification = require('../models/notificationModel');
const asyncErrorHandler = require('../middlewares/asyncErrorHandler');

const audienceFilter = (req) => {
    if (['admin', 'superadmin'].includes(req.user.role)) {
        return { $or: [{ audience: 'admin' }, { audience: 'all' }] };
    }
    return { $or: [{ audience: 'all' }, { audience: 'user', userId: String(req.user._id) }] };
};

exports.getNotifications = asyncErrorHandler(async (req, res) => {
    const unreadOnly = req.query.unread === 'true';
    const filter = audienceFilter(req);
    if (unreadOnly) {
        filter.read = false;
    }
    const notifications = await Notification.find(filter).sort('-createdAt').limit(100);
    const unread = (await Notification.find({ ...audienceFilter(req), read: false }).limit(100)).length;
    res.status(200).json({ success: true, notifications, unread });
});

exports.markNotificationRead = asyncErrorHandler(async (req, res) => {
    const filter = { ...audienceFilter(req), _id: req.params.id };
    const unread = await Notification.findOne(filter);
    if (unread) {
        await Notification.updateOne(filter, { $set: { read: true, readAt: new Date() } });
    }
    res.status(200).json({ success: true });
});

exports.markAllNotificationsRead = asyncErrorHandler(async (req, res) => {
    const notifications = await Notification.find(audienceFilter(req));
    await Promise.all(notifications.map((item) =>
        Notification.updateOne({ _id: item._id }, { $set: { read: true, readAt: new Date() } })
    ));
    res.status(200).json({ success: true });
});
