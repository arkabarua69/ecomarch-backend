const ErrorHandler = require("../utils/errorHandler");
const { notifyErrorEvent } = require("../utils/discordNotify");

module.exports = (err, req, res, next) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
        err.statusCode = 413;
        err.message = 'Image is too large. Maximum upload size is 32 MB.';
    }
    err.statusCode = err.statusCode || 500;
    err.message = err.message || "Internal Server Error";

    // MongoDB invalid ObjectId
    if (err.name === "CastError") {
        const message = `Resource Not Found. Invalid: ${err.path}`;
        err = new ErrorHandler(message, 400);
    }

    // Mongoose duplicate key
    if (err.code === 11000) {
        const message = `Duplicate ${Object.keys(err.keyValue)} entered`;
        err = new ErrorHandler(message, 400);
    }

    // JWT expired — check name (not code)
    if (err.name === "TokenExpiredError") {
        err = new ErrorHandler("Token has expired. Please login again", 401);
    }

    // JWT malformed — check name (not code)
    if (err.name === "JsonWebTokenError") {
        err = new ErrorHandler("Invalid token. Please login again", 401);
    }

    // Discord alert for genuine server faults only (5xx). Client errors (4xx)
    // are expected and would only spam the channel. Best-effort, never awaited.
    if (err.statusCode >= 500) {
        const safeMessage = String(err.message).replace(
            /(secret|password|token|authorization|cookie)(["']?\s*[:=]\s*["']?)[^,"'\s}]+/gi,
            '$1$2[redacted]'
        );
        console.error('[api:error]', JSON.stringify({
            method: req?.method,
            path: req?.path,
            statusCode: err.statusCode,
            name: err.name,
            code: err.code,
            message: safeMessage.slice(0, 300),
        }));
        notifyErrorEvent(err, {
            statusCode: err.statusCode,
            method: req?.method,
            url: req?.originalUrl || req?.url,
            user: req?.user,
        }).catch(() => {});
    }

    // Don't leak stack traces in production
    const response = {
        success: false,
        message: process.env.NODE_ENV === 'production' && err.statusCode >= 500
            ? 'Internal server error'
            : err.message,
    };

    if (process.env.NODE_ENV !== 'production') {
        response.stack = err.stack;
    }

    res.status(err.statusCode).json(response);
};
