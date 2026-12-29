const { createDocumentModel } = require('./mysqlDocumentModel');
const Ticket = createDocumentModel('tickets');
Ticket.TicketReply = createDocumentModel('ticketreplies');
module.exports = Ticket;
