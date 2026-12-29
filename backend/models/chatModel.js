const { createDocumentModel } = require('./mysqlDocumentModel');
const ChatConversation = createDocumentModel('chatconversations');
ChatConversation.ChatMessage = createDocumentModel('chatmessages');
module.exports = ChatConversation;
