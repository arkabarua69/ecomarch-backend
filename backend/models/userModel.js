const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { createDocumentModel } = require('./mysqlDocumentModel');

const User = createDocumentModel('users');

const originalCreate = User.create.bind(User);
User.create = async function (data) {
    const password = data.password;
    if (password) data.password = await bcrypt.hash(password, 10);
    const user = await originalCreate(data);
    return user;
};

User.prototypeSave = true;

const { createDocumentModel: _, getValue } = require('./mysqlDocumentModel');

User.prototypeDocumentMethods = (document) => document;

const attachUserMethods = (document) => {
    if (!document) return document;
    document.getJWTToken = function () {
        return jwt.sign(
            { id: this._id, tokenVersion: Number(this.tokenVersion || 0), jti: crypto.randomUUID() },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRE }
        );
    };
    document.comparePassword = async function (enteredPassword) {
        if (typeof enteredPassword !== 'string' || typeof this.password !== 'string' || !this.password) {
            return false;
        }
        try {
            return await bcrypt.compare(enteredPassword, this.password);
        } catch (_) {
            return false;
        }
    };
    document.getResetPasswordToken = function () {
        const resetToken = crypto.randomBytes(20).toString('hex');
        this.resetPasswordToken = crypto.createHash('sha256').update(resetToken).digest('hex');
        this.resetPasswordExpire = Date.now() + 15 * 60 * 1000;
        return resetToken;
    };
    return document;
};

for (const methodName of ['find', 'findOne', 'findById']) {
    const original = User[methodName].bind(User);
    User[methodName] = function (...args) {
        const query = original(...args);
        const execute = query.execute.bind(query);
        query.execute = async () => {
            const result = await execute();
            if (Array.isArray(result)) return result.map(attachUserMethods);
            return attachUserMethods(result);
        };
        return query;
    };
}

module.exports = User;
