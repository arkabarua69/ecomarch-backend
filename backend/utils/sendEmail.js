// const nodeMailer = require('nodemailer');
const sgMail = require('@sendgrid/mail')
const apiKey = process.env.SENDGRID_API_KEY || '';
if (apiKey.startsWith('SG.')) {
    sgMail.setApiKey(apiKey);
}

const sendEmail = async (options) => {
    if (!apiKey.startsWith('SG.')) {
        return { skipped: true, reason: 'SENDGRID_API_KEY is not configured' };
    }
    const msg = {
        to: options.email,
        from: process.env.SENDGRID_MAIL,
        templateId: options.templateId,
        dynamic_template_data: options.data,
    };
    await sgMail.send(msg);
};

module.exports = sendEmail;