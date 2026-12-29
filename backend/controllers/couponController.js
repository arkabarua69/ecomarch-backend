const Coupon = require('../models/couponModel');
const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const ErrorHandler = require('../utils/errorHandler');

const normalizeCode = (code) => String(code || '').trim().replace(/\s+/g, '').toUpperCase();

const getCouponDiscount = (coupon, subtotal) => {
    const value = Number(coupon.value) || 0;
    const minSubtotal = Number(coupon.minSubtotal) || 0;
    if (subtotal < minSubtotal) return 0;
    let discount = coupon.type === 'percent'
        ? Math.floor(subtotal * value / 100)
        : value;
    const maxDiscount = Number(coupon.maxDiscount) || 0;
    if (maxDiscount > 0) discount = Math.min(discount, maxDiscount);
    return Math.max(0, Math.min(discount, subtotal));
};

const validateCouponDocument = asyncErrorHandler(async (req, res, next) => {
    const code = normalizeCode(req.body.code);
    const subtotal = Number(req.body.subtotal);
    if (!code) return next(new ErrorHandler('Enter a coupon code.', 400));
    if (!Number.isFinite(subtotal) || subtotal < 0) {
        return next(new ErrorHandler('Invalid cart subtotal.', 400));
    }

    const coupon = await Coupon.findOne({ code });
    if (!coupon) return next(new ErrorHandler('Coupon code is invalid.', 404));
    if (!coupon.active) return next(new ErrorHandler('This coupon is not active.', 400));

    const now = Date.now();
    if (coupon.startsAt && new Date(coupon.startsAt).getTime() > now) {
        return next(new ErrorHandler('This coupon is not available yet.', 400));
    }
    if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < now) {
        return next(new ErrorHandler('This coupon has expired.', 400));
    }

    const usedCount = Number(coupon.usedCount) || 0;
    const usageLimit = Number(coupon.usageLimit) || 0;
    if (usageLimit > 0 && usedCount >= usageLimit) {
        return next(new ErrorHandler('This coupon has reached its usage limit.', 400));
    }

    const minSubtotal = Number(coupon.minSubtotal) || 0;
    if (subtotal < minSubtotal) {
        return next(new ErrorHandler(`Minimum cart amount is Tk ${minSubtotal.toLocaleString()}.`, 400));
    }

    if (req.user) {
        const perUserLimit = Number(coupon.perUserLimit) || 0;
        if (perUserLimit > 0) {
            const usage = (coupon.usedBy || []).find((entry) =>
                String(entry.userId) === String(req.user._id)
            );
            if (usage && Number(usage.count) >= perUserLimit) {
                return next(new ErrorHandler('You have already used this coupon.', 400));
            }
        }
    }

    const discount = getCouponDiscount(coupon, subtotal);
    res.status(200).json({
        success: true,
        coupon: {
            code: coupon.code,
            type: coupon.type,
            value: Number(coupon.value) || 0,
            minSubtotal,
            maxDiscount: Number(coupon.maxDiscount) || 0,
        },
        discount,
        subtotal,
        grandTotal: subtotal - discount,
    });
});

const getCoupons = asyncErrorHandler(async (_req, res) => {
    const coupons = await Coupon.find().sort('-createdAt').limit(500);
    res.status(200).json({ success: true, coupons });
});

const createCoupon = asyncErrorHandler(async (req, res, next) => {
    const code = normalizeCode(req.body.code);
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
        return next(new ErrorHandler('Coupon code must be 3-30 characters: letters, numbers, - or _.', 400));
    }
    if (await Coupon.findOne({ code })) {
        return next(new ErrorHandler('Coupon code already exists.', 409));
    }

    const type = req.body.type === 'fixed' ? 'fixed' : 'percent';
    const value = Number(req.body.value);
    if (!Number.isFinite(value) || value <= 0) {
        return next(new ErrorHandler('Coupon value must be greater than zero.', 400));
    }
    if (type === 'percent' && value > 100) {
        return next(new ErrorHandler('Percent discount cannot exceed 100%.', 400));
    }

    const coupon = await Coupon.create({
        code,
        title: String(req.body.title || '').trim().slice(0, 80),
        type,
        value,
        minSubtotal: Math.max(0, Number(req.body.minSubtotal) || 0),
        maxDiscount: Math.max(0, Number(req.body.maxDiscount) || 0),
        usageLimit: Math.max(0, Number(req.body.usageLimit) || 0),
        perUserLimit: Math.max(0, Number(req.body.perUserLimit) || 0),
        startsAt: req.body.startsAt || '',
        expiresAt: req.body.expiresAt || '',
        active: req.body.active !== false,
        usedCount: 0,
        usedBy: [],
    });
    res.status(201).json({ success: true, coupon });
});

const updateCoupon = asyncErrorHandler(async (req, res, next) => {
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) return next(new ErrorHandler('Coupon not found.', 404));

    if (req.body.code !== undefined) {
        const code = normalizeCode(req.body.code);
        if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
            return next(new ErrorHandler('Invalid coupon code.', 400));
        }
        const duplicate = await Coupon.findOne({ code });
        if (duplicate && String(duplicate._id) !== String(coupon._id)) {
            return next(new ErrorHandler('Coupon code already exists.', 409));
        }
        coupon.code = code;
    }
    if (req.body.title !== undefined) coupon.title = String(req.body.title).trim().slice(0, 80);
    if (req.body.type !== undefined) coupon.type = req.body.type === 'fixed' ? 'fixed' : 'percent';
    if (req.body.value !== undefined) coupon.value = Number(req.body.value);
    if (req.body.minSubtotal !== undefined) coupon.minSubtotal = Math.max(0, Number(req.body.minSubtotal) || 0);
    if (req.body.maxDiscount !== undefined) coupon.maxDiscount = Math.max(0, Number(req.body.maxDiscount) || 0);
    if (req.body.usageLimit !== undefined) coupon.usageLimit = Math.max(0, Number(req.body.usageLimit) || 0);
    if (req.body.perUserLimit !== undefined) coupon.perUserLimit = Math.max(0, Number(req.body.perUserLimit) || 0);
    if (req.body.startsAt !== undefined) coupon.startsAt = req.body.startsAt || '';
    if (req.body.expiresAt !== undefined) coupon.expiresAt = req.body.expiresAt || '';
    if (req.body.active !== undefined) coupon.active = Boolean(req.body.active);

    if (!Number.isFinite(Number(coupon.value)) || Number(coupon.value) <= 0) {
        return next(new ErrorHandler('Coupon value must be greater than zero.', 400));
    }
    if (coupon.type === 'percent' && Number(coupon.value) > 100) {
        return next(new ErrorHandler('Percent discount cannot exceed 100%.', 400));
    }
    await coupon.save();
    res.status(200).json({ success: true, coupon });
});

const deleteCoupon = asyncErrorHandler(async (req, res, next) => {
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) return next(new ErrorHandler('Coupon not found.', 404));
    await Coupon.deleteOne({ _id: req.params.id });
    res.status(200).json({ success: true, message: 'Coupon deleted.' });
});

module.exports = {
    normalizeCode,
    getCouponDiscount,
    validateCouponDocument,
    getCoupons,
    createCoupon,
    updateCoupon,
    deleteCoupon,
};
