const Notification = require('../models/notificationModel');

const pushNotification = async ({
    audience = 'user',
    userId = '',
    title,
    message,
    type = 'info',
    link = '',
}) => {
    try {
        await Notification.create({
            audience,
            userId: userId ? String(userId) : '',
            title: String(title || '').slice(0, 120),
            message: String(message || '').slice(0, 500),
            type,
            link,
            read: false,
            createdAt: new Date(),
        });
    } catch (err) {
        console.error('Notification create failed:', err.message);
    }
};

module.exports = { pushNotification };
