const jwt = require('jsonwebtoken');
const User = require('../models/userModel');
const ErrorHandler = require('../utils/errorHandler');
const asyncErrorHandler = require('./asyncErrorHandler');

exports.isAuthenticatedUser = asyncErrorHandler(async (req, res, next) => {

    const cookieToken = req.cookies && req.cookies.token;
    const authorization = String(req.headers.authorization || '');
    const bearerToken = authorization.startsWith('Bearer ')
        ? authorization.slice(7).trim()
        : '';
    const token = cookieToken || bearerToken;

    if (!token) {
        return next(new ErrorHandler("Please Login to Access this resource", 401))
    }

    try {
        const decodedData = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decodedData.id);
        
        if (!user) {
            return next(new ErrorHandler("User account has been deleted or deactivated", 401));
        }
        if (Number(decodedData.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
            res.clearCookie('token', { path: '/' });
            return next(new ErrorHandler("Session is no longer active", 401));
        }
        
        req.user = user;
        next();
    } catch (err) {
        if (err.name === 'TokenExpiredError') {
            return next(new ErrorHandler("Token has expired. Please login again", 401));
        }
        if (err.name === 'JsonWebTokenError') {
            return next(new ErrorHandler("Invalid token. Please login again", 401));
        }
        return next(err);
    }
});

exports.authorizeRoles = (...roles) => {
    return (req, res, next) => {
        const role = req.user.role;
        const isSuperadmin = role === 'superadmin';
        const hasAdminAccess = roles.includes('admin') && isSuperadmin;

        if (!roles.includes(role) && !hasAdminAccess) {
            return next(new ErrorHandler(`Role: ${req.user.role} is not allowed`, 403));
        }
        next();
    }
}

// Like isAuthenticatedUser but never blocks the request: a valid token attaches
// req.user, otherwise the request continues as a guest (req.user stays null).
// Used by the checkout endpoint so logged-in buyers get an account order while
// guests still get a guest order — one endpoint, two order types.
exports.optionalAuth = asyncErrorHandler(async (req, res, next) => {
    const cookieToken = req.cookies && req.cookies.token;
    const authorization = String(req.headers.authorization || '');
    const bearerToken = authorization.startsWith('Bearer ')
        ? authorization.slice(7).trim()
        : '';
    const token = cookieToken || bearerToken;
    if (!token) return next();

    try {
        const decodedData = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decodedData.id);
        if (
            user
            && Number(decodedData.tokenVersion || 0) === Number(user.tokenVersion || 0)
        ) req.user = user;
    } catch (err) {
        // invalid / expired token → treat as guest, don't block checkout
    }
    next();
});