const fs = require('fs');
const path = require('path');
const { logEvent } = require('./discordNotify');

const auditDir = path.join(__dirname, '..', '..', 'logs');
const auditFile = path.join(auditDir, 'admin-audit.log');

exports.logAdminAction = (req, res, extra = {}) => {
    const record = {
        at: new Date().toISOString(),
        actorId: req.user ? String(req.user._id || req.user.id || '') : '',
        actorRole: req.user ? String(req.user.role || '') : '',
        method: req.method,
        path: req.originalUrl || req.url,
        statusCode: res.statusCode,
        ip: req.ip,
        userAgent: String(req.get('user-agent') || '').slice(0, 500),
        ...extra,
    };

    try {
        fs.mkdirSync(auditDir, { recursive: true });
        fs.appendFileSync(auditFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch (_) {}

    logEvent('admin_action', {
        title: '🛡️ Sensitive admin action',
        fields: [
            { name: 'Actor', value: record.actorId || 'unknown', inline: true },
            { name: 'Role', value: record.actorRole || 'unknown', inline: true },
            { name: 'Request', value: `${record.method} ${record.path}`, inline: false },
            { name: 'Result', value: String(record.statusCode), inline: true },
            { name: 'IP', value: record.ip || 'unknown', inline: true },
        ],
    }).catch(() => {});
};
