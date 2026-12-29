const { createDocumentModel } = require('./mysqlDocumentModel');

const Notification = createDocumentModel('notifications');

module.exports = Notification;
