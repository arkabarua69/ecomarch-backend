const { v4: uuidv4 } = require('uuid');
const StoreOrder = require('../models/storeOrderModel');
const Product = require('../models/productModel');
const { notifyOrderEvent } = require('../utils/discordNotify');
const { sign: signTrackingToken, verify: verifyTrackingToken } = require('../utils/trackingToken');
const { cacheGet, cacheSet } = require('../utils/redis');
const { getConfig, placeOrder } = require('../utils/businessKoro');
const { pushNotification } = require('../utils/notificationService');
const Coupon = require('../models/couponModel');
const { normalizeCode, getCouponDiscount } = require('./couponController');

const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';

// Accepts 01712345678, +8801712345678, spaces/dashes and Bengali numerals
const normalizePhone = (raw = '') => {
    let value = String(raw).trim();
    value = value.replace(/[০-৯]/g, (d) => String(BENGALI_DIGITS.indexOf(d)));
    value = value.replace(/[\s\-().]/g, '');

    if (/^(\+?880)1[3-9]\d{8}$/.test(value)) {
        value = value.replace(/^\+?880/, '0');
    }
    return value;
};

const isValidPhone = (value) => /^01[3-9]\d{8}$/.test(value);

// Active delivery charges: Admin → Homepage settings first, env defaults after.
const getActiveDeliveryCharges = async () => {
    try {
        const SiteConfig = require('../models/siteConfigModel');
        const settings = await SiteConfig.findOne();
        if (settings && settings.delivery) {
            return {
                insideDhaka: Number(settings.delivery.insideDhaka) || 70,
                outsideDhaka: Number(settings.delivery.outsideDhaka) || 130,
            };
        }
    } catch (e) { /* fallback below */ }
    return {
        insideDhaka: Number(process.env.DELIVERY_CHARGE_INSIDE_DHAKA) || 70,
        outsideDhaka: Number(process.env.DELIVERY_CHARGE_OUTSIDE_DHAKA) || 130,
    };
};

// GET /api/v1/store/config  (public - checkout needs delivery charges + payment numbers)
// Values come from Admin → Homepage settings (editable without code), with fallbacks.
const getStoreConfig = async (req, res) => {
    let settings = null;
    try {
        const SiteConfig = require('../models/siteConfigModel');
        settings = await SiteConfig.findOne().sort('-updatedAt');
    } catch (e) { /* fall through to defaults */ }

    const delivery = {
        insideDhaka: Number(settings && settings.delivery && settings.delivery.insideDhaka) || Number(process.env.DELIVERY_CHARGE_INSIDE_DHAKA) || 70,
        outsideDhaka: Number(settings && settings.delivery && settings.delivery.outsideDhaka) || Number(process.env.DELIVERY_CHARGE_OUTSIDE_DHAKA) || 130,
    };
    const payment = {
        methods: ['COD', 'bKash', 'Nagad', 'Rocket'],
        bKashNumber: (settings && settings.payment && settings.payment.bKashNumber) || process.env.PAYMENT_BKASH_NUMBER || '',
        nagadNumber: (settings && settings.payment && settings.payment.nagadNumber) || process.env.PAYMENT_NAGAD_NUMBER || '',
        rocketNumber: (settings && settings.payment && settings.payment.rocketNumber) || process.env.PAYMENT_ROCKET_NUMBER || '',
    };

    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return res.status(200).json({
        success: true,
        currency: 'BDT',
        deliveryCharges: delivery,
        payment,
        // Orders are always saved in this shop's own database — no external
        // fulfilment service is required any more.
        configured: true,
    });
};

// POST /api/v1/store/orders  (public - guests can order without an account)
// Saves the order in our database with status PENDING_APPROVAL; an admin then
// approves or cancels it from the Store Orders page.
const createStoreOrder = async (req, res) => {
    const reservedStock = [];
    try {
        const { items, customer = {}, payment = {}, delivery = {}, couponCode } = req.body || {};
        const idempotencyKey = String(req.get('x-idempotency-key') || '').trim();
        if (!/^[A-Za-z0-9._-]{16,128}$/.test(idempotencyKey)) {
            return res.status(400).json({ success: false, message: 'A unique idempotency key is required.' });
        }
        const prior = await cacheGet(`order:${idempotencyKey}`);
        if (prior) return res.status(200).json(prior);

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'Cart is empty.' });
        }

        const name = String(customer.name || '').trim();
        const phone = normalizePhone(customer.phone);
        const address = String(customer.address || '').trim();
        const division = String(customer.division || '').trim();
        const district = String(customer.district || '').trim();
        const area = String(customer.area || '').trim();

        if (!name || !address || !division || !district) {
            return res.status(400).json({ success: false, message: 'Name, address, division and district are required.' });
        }
        if (!isValidPhone(phone)) {
            return res.status(400).json({ success: false, message: 'Enter a valid Bangladeshi mobile number (e.g. 01712345678).' });
        }

        // Cash on Delivery needs no advance payment, so no TrxID either —
        // the customer pays everything (items + delivery) on arrival.
        const method = payment.method === undefined || payment.method === null || payment.method === ''
            ? 'bKash'
            : payment.method;
        if (!['COD', 'bKash', 'Nagad', 'Rocket'].includes(method)) {
            return res.status(400).json({ success: false, message: 'Select a supported payment method.' });
        }

        if (method === 'Rocket') {
            const SiteConfig = require('../models/siteConfigModel');
            const settings = await SiteConfig.findOne().sort('-updatedAt');
            const rocketNumber = (settings && settings.payment && settings.payment.rocketNumber) || process.env.PAYMENT_ROCKET_NUMBER || '';
            if (!rocketNumber) {
                return res.status(400).json({ success: false, message: 'Rocket payments are not configured yet.' });
            }
        }

        const transactionId = String(payment.transactionId || '').trim();
        if (method !== 'COD' && transactionId.length < 4) {
            return res.status(400).json({ success: false, message: 'Transaction ID (TrxID) is required.' });
        }

        // COD is trust-based: the admin grants it per user (Admin → Users →
        // COD toggle). Guests and users without the flag must use an advance
        // payment method or contact the admin on WhatsApp first.
        // Admins can always use COD.
        if (method === 'COD') {
            const codOk = req.user && (
                req.user.role === 'admin'
                || req.user.role === 'superadmin'
                || req.user.codAllowed === true
            );
            if (!codOk) {
                return res.status(403).json({
                    success: false,
                    message: 'Cash on Delivery is not enabled for your account. Contact the admin on WhatsApp to enable COD, or choose bKash, Nagad, or Rocket.',
                });
            }
        }

        const zone = delivery.zone === 'outside-dhaka' ? 'outside-dhaka' : 'inside-dhaka';
        const charges = await getActiveDeliveryCharges();
        const deliveryCharge = zone === 'inside-dhaka'
            ? Number(charges.insideDhaka) || 70
            : Number(charges.outsideDhaka) || 130;

        const productIds = items.map((i) => i.productId);
        const products = await Product.find({ _id: { $in: productIds } }).select('+bkCostPrice');

        const notOrderable = [];
        const orderItems = [];

        for (const item of items) {
            const product = products.find((p) => String(p._id) === String(item.productId));
            const quantity = Number(item.quantity);

            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
                notOrderable.push(`${item.productId || 'Unknown product'} (invalid quantity)`);
                continue;
            }
            if (!product) {
                notOrderable.push(item.productId);
                continue;
            }
            if (Number(product.stock) < quantity) {
                notOrderable.push(`${product.name} (only ${Number(product.stock) || 0} in stock)`);
                continue;
            }
            if (product.bkCostPrice && product.price <= product.bkCostPrice) {
                return res.status(400).json({
                    success: false,
                    message: `"${product.name}": selling price must be higher than the product cost price.`,
                });
            }

            orderItems.push({ product, quantity, sellingPrice: product.price });
        }

        if (notOrderable.length) {
            return res.status(400).json({ success: false, message: `These items cannot be ordered: ${notOrderable.join(', ')}` });
        }

        for (const { product, quantity } of orderItems) {
            const reserved = await Product.updateOne(
                { _id: product._id, stock: { $gte: quantity } },
                { $inc: { stock: -quantity } }
            );
            if (!reserved.matchedCount) {
                for (const reservedItem of reservedStock) {
                    await Product.updateOne(
                        { _id: reservedItem.productId },
                        { $inc: { stock: reservedItem.quantity } }
                    ).catch(() => {});
                }
                return res.status(409).json({ success: false, message: `${product.name} no longer has enough stock.` });
            }
            reservedStock.push({ productId: product._id, quantity });
        }

        const groupId = uuidv4();
        const orderId = `GV-${groupId.replace(/-/g, '').slice(-12).toUpperCase()}`;
        const trackingToken = signTrackingToken(groupId);
        const customerDoc = { name, phone, address, division, district, area };
        const paymentDoc = { method, transactionId, coupon: appliedCoupon };
        const deliveryDoc = { zone, charge: deliveryCharge, paidByCustomer: method !== 'COD' };

        const itemsTotal = orderItems.reduce((sum, { quantity, sellingPrice }) => sum + sellingPrice * quantity, 0);
        let couponDiscount = 0;
        let appliedCoupon = null;
        if (couponCode) {
            const code = normalizeCode(couponCode);
            const coupon = await Coupon.findOne({ code });
            if (!coupon) return res.status(400).json({ success: false, message: 'Coupon code is invalid.' });
            if (!coupon.active) return res.status(400).json({ success: false, message: 'This coupon is not active.' });

            const now = Date.now();
            if (coupon.startsAt && new Date(coupon.startsAt).getTime() > now) {
                return res.status(400).json({ success: false, message: 'This coupon is not available yet.' });
            }
            if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < now) {
                return res.status(400).json({ success: false, message: 'This coupon has expired.' });
            }
            const usedCount = Number(coupon.usedCount) || 0;
            const usageLimit = Number(coupon.usageLimit) || 0;
            if (usageLimit > 0 && usedCount >= usageLimit) {
                return res.status(400).json({ success: false, message: 'This coupon has reached its usage limit.' });
            }
            const minSubtotal = Number(coupon.minSubtotal) || 0;
            if (itemsTotal < minSubtotal) {
                return res.status(400).json({ success: false, message: `Minimum cart amount is Tk ${minSubtotal.toLocaleString()}.` });
            }
            if (req.user) {
                const perUserLimit = Number(coupon.perUserLimit) || 0;
                if (perUserLimit > 0) {
                    const usage = (coupon.usedBy || []).find((entry) => String(entry.userId) === String(req.user._id));
                    if (usage && Number(usage.count) >= perUserLimit) {
                        return res.status(400).json({ success: false, message: 'You have already used this coupon.' });
                    }
                }
            }
            couponDiscount = getCouponDiscount(coupon, itemsTotal);
            appliedCoupon = {
                _id: String(coupon._id),
                code: coupon.code,
                type: coupon.type,
                value: Number(coupon.value) || 0,
                discount: couponDiscount,
            };
            if (couponDiscount <= 0) {
                return res.status(400).json({ success: false, message: 'This coupon cannot be applied to the current cart.' });
            }
        }

        const consumeAppliedCoupon = async () => {
            if (!appliedCoupon) return;
            const coupon = await Coupon.findById(appliedCoupon._id);
            if (!coupon) return;
            coupon.usedCount = (Number(coupon.usedCount) || 0) + 1;
            if (req.user) {
                const usedBy = Array.isArray(coupon.usedBy) ? coupon.usedBy : [];
                const usage = usedBy.find((entry) => String(entry.userId) === String(req.user._id));
                if (usage) usage.count = (Number(usage.count) || 0) + 1;
                else usedBy.push({ userId: String(req.user._id), count: 1 });
                coupon.usedBy = usedBy;
            }
            await coupon.save();
        };
        const adminQueueDocs = orderItems.map(({ product, quantity, sellingPrice }) => ({
            groupId,
            orderId,
            user: null,
            product: {
                productId: product._id,
                name: product.name,
                image: product.images && product.images[0] ? product.images[0].url : '',
            },
            customer: customerDoc,
            payment: paymentDoc,
            delivery: deliveryDoc,
            pricing: {
                quantity,
                sellingPrice,
                total: sellingPrice * quantity,
                discount: couponDiscount > 0 ? couponDiscount : 0,
            },
        }));

        const forwardToBusinessKoro = async () => {
            try {
                const config = await getConfig();
                if (!config.enabled || !config.autoOrder) return null;

                const items = orderItems
                    .filter(({ product }) => product.supplierId)
                    .map(({ product, quantity, sellingPrice }) => ({
                        productId: String(product.supplierId),
                        quantity,
                        sellingPrice,
                    }));
                if (!items.length) return null;

                return await placeOrder({
                    items,
                    externalOrderId: orderId,
                    customerName: name,
                    customerPhone: phone,
                    customerAddress: address,
                    customerDivision: division,
                    customerDistrict: district,
                    customerArea: area,
                    deliveryChargePaidByCustomer: config.deliveryPaidByCustomer !== false,
                });
            } catch (error) {
                console.error('[business-koro] order forwarding failed:', error.message);
                return { success: false, message: error.message };
            }
        };

        // ── Logged-in buyer → account order (Online Orders page) ──────────
        // Store every logged-in buyer order in the same Store Orders table used
        // by the admin and guest checkout. The classic orders table is no longer
        // written by checkout.
        if (req.user) {
            const accountQueueDocs = adminQueueDocs.map((doc) => ({
                ...doc,
                user: req.user._id,
            }));
            const created = await StoreOrder.insertMany(accountQueueDocs);
            await consumeAppliedCoupon();

            pushNotification({
                audience: 'admin',
                title: 'New order received',
                message: `${customerDoc.name} placed order ${orderId}.`,
                type: 'order',
                link: '/admin/orders',
            }).catch(() => {});
            pushNotification({
                audience: 'user',
                userId: String(req.user._id),
                title: 'Order placed',
                message: `Your order ${orderId} was placed successfully.`,
                type: 'order',
                link: '/orders',
            }).catch(() => {});

            notifyOrderEvent('created', {
                _id: groupId,
                groupId,
                orderId,
                customer: customerDoc,
                payment: paymentDoc,
                delivery: deliveryDoc,
                status: 'PENDING_APPROVAL',
                pricing: { quantity: orderItems.reduce((s, i) => s + i.quantity, 0), total: itemsTotal + deliveryCharge },
                orderItems: orderItems.map(({ product, quantity, sellingPrice }) => ({ name: product.name, price: sellingPrice, quantity })),
                product: { name: orderItems[0]?.product?.name, image: orderItems[0]?.product?.images?.[0]?.url },
            }).catch(() => {});

            const responsePayload = {
                success: true,
                message: 'Order placed successfully.',
                account: true,
                orderId,
                trackingReference: groupId,
                trackingToken,
                status: 'Processing',
                summary: {
                    itemsTotal,
                    couponDiscount,
                    coupon: appliedCoupon?.code || '',
                    deliveryCharge,
                    grandTotal: itemsTotal - couponDiscount + deliveryCharge,
                    currency: 'BDT',
                },
                orderIds: created.map((o) => o._id),
            };
            const supplierPayload = await forwardToBusinessKoro();
            if (supplierPayload) responsePayload.supplierOrder = supplierPayload;
            await cacheSet(`order:${idempotencyKey}`, responsePayload, 24 * 60 * 60);
            return res.status(201).json(responsePayload);
        }

        // ── Guest → store order (Store Orders page, admin approves) ────────
        const docs = adminQueueDocs;
        const created = await StoreOrder.insertMany(docs);
        await consumeAppliedCoupon();
        pushNotification({
            audience: 'admin',
            title: 'New order received',
            message: `${customerDoc.name} placed order ${orderId}.`,
            type: 'order',
            link: '/admin/orders',
        }).catch(() => {});

        // Discord: announce the new order in the orders channel (best-effort).
        // One message per order group, listing every line item.
        notifyOrderEvent('created', {
            _id: groupId,
            groupId,
            orderId,
            customer: customerDoc,
            payment: paymentDoc,
            delivery: deliveryDoc,
            status: 'PENDING_APPROVAL',
            pricing: {
                quantity: docs.reduce((sum, d) => sum + d.pricing.quantity, 0),
                total: itemsTotal + deliveryCharge,
            },
            orderItems: docs.map((d) => ({
                name: d.product.name,
                price: d.pricing.sellingPrice,
                quantity: d.pricing.quantity,
            })),
            product: { name: docs[0]?.product?.name, image: docs[0]?.product?.image },
        }).catch(() => {});

        const responsePayload = {
            success: true,
            message: 'Order recorded. Awaiting approval.',
            groupId,
            orderId,
            trackingReference: groupId,
            trackingToken,
            status: 'PENDING_APPROVAL',
            summary: {
                itemsTotal,
                couponDiscount,
                coupon: appliedCoupon?.code || '',
                deliveryCharge,
                grandTotal: itemsTotal - couponDiscount + deliveryCharge,
                currency: 'BDT',
            },
            orderIds: created.map((o) => o._id),
        };
        const supplierPayload = await forwardToBusinessKoro();
        if (supplierPayload) responsePayload.supplierOrder = supplierPayload;
        await cacheSet(`order:${idempotencyKey}`, responsePayload, 24 * 60 * 60);
        return res.status(201).json(responsePayload);
    } catch (err) {
        for (const { productId, quantity } of reservedStock) {
            await Product.updateOne({ _id: productId }, { $inc: { stock: quantity } }).catch(() => {});
        }
        console.error('[store-order] create failed:', {
            message: err.message,
            code: err.code,
            stack: err.stack,
        });
        return res.status(500).json({ success: false, message: 'Unable to place the order.' });
    }
};

// GET /api/v1/store/orders/:groupId  (public - guest order status)
const getStoreOrderGroup = async (req, res) => {
    try {
        const groupId = String(req.params.groupId || '').trim();
        const trackingToken = String(req.query.token || req.get('x-tracking-token') || '').trim();
        if (!verifyTrackingToken(trackingToken, groupId)) {
            return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });
        }
        const orders = await StoreOrder.find({ groupId }).sort('createdAt');
        if (!orders.length) return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });

        const charges = await getActiveDeliveryCharges();
        const deliveryCharge = orders[0].delivery.charge;
        const itemsTotal = orders.reduce((sum, o) => sum + o.pricing.total, 0);

        return res.status(200).json({
            success: true,
            reference: req.params.groupId,
            status: orders.every((o) => o.status === 'APPROVED' || o.status === 'CANCELLED')
                && orders.some((o) => o.status === 'APPROVED') ? 'APPROVED'
                : 'PENDING_APPROVAL',
            items: orders.map((o) => ({
                name: o.product.name,
                image: o.product.image,
                quantity: o.pricing.quantity,
                sellingPrice: o.pricing.sellingPrice,
                status: o.status,
            })),
            summary: { itemsTotal, deliveryCharge, grandTotal: itemsTotal + deliveryCharge, currency: 'BDT' },
            deliveryCharges: charges,
        });
    } catch (err) {
        console.log(`Store order group error: ${err.message}`);
        return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });
    }
};

// GET /api/v1/admin/store/orders  (admin)
const getStoreOrders = async (req, res) => {
    try {
        const orders = await StoreOrder.find({})
            .sort('-createdAt')
            .limit(200)
            .populate('user', 'name email');
        return res.status(200).json({ success: true, orders });
    } catch (err) {
        console.log(`Store orders list error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// PUT /api/v1/admin/store/orders/:id/approve  (admin)
// Marks the order as approved (ready to fulfil). The Business Koro forwarding
// step was removed — orders now live entirely in this shop's own database.
const approveStoreOrder = async (req, res) => {
    try {
        const order = await StoreOrder.findById(req.params.id);
        if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

        if (order.status === 'APPROVED') {
            return res.status(400).json({ success: false, message: 'Order is already approved.' });
        }
        if (order.status === 'CANCELLED') {
            return res.status(400).json({ success: false, message: 'Cancelled orders cannot be approved.' });
        }

        order.status = 'APPROVED';
        order.approvedBy = req.user && req.user.id;
        await order.save();
        if (order.groupId) {
            if (fulfilment !== undefined) {
                await StoreOrder.updateMany(
                    { groupId: order.groupId },
                    { $set: { fulfilment } }
                );
            }
            if (paymentVerified !== undefined) {
                await StoreOrder.updateMany(
                    { groupId: order.groupId },
                    { $set: { 'payment.verified': !!paymentVerified, 'payment.verifiedAt': paymentVerified ? new Date() : undefined } }
                );
            }
        }
        if (order.groupId) {
            await StoreOrder.updateMany(
                { groupId: order.groupId },
                { $set: { status: 'APPROVED', approvedBy: req.user && req.user.id } }
            );
        }

        // Discord: order approved by an admin
        notifyOrderEvent('approved', order.toObject(), { by: req.user?.email }).catch(() => {});
        pushNotification({
            audience: 'admin',
            title: 'Order approved',
            message: `Order ${order.orderId} was approved.`,
            type: 'order',
            link: '/admin/orders',
        }).catch(() => {});
        pushNotification({
            audience: 'user',
            userId: String(order.user || ''),
            title: 'Order approved',
            message: `Your order ${order.orderId} was approved.`,
            type: 'order',
            link: '/orders',
        }).catch(() => {});

        return res.status(200).json({ success: true, order });
    } catch (err) {
        console.log(`Store order approve error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// PUT /api/v1/admin/store/orders/:id/cancel  (admin)
const cancelStoreOrder = async (req, res) => {
    try {
        const order = await StoreOrder.findById(req.params.id);
        if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

        if (order.status === 'CANCELLED') {
            return res.status(400).json({ success: false, message: 'Order is already cancelled.' });
        }
        if (order.fulfilment === 'DELIVERED') {
            return res.status(400).json({ success: false, message: 'A delivered order cannot be cancelled.' });
        }

        order.status = 'CANCELLED';
        order.fulfilment = 'CANCELLED';
        await order.save();
        if (order.groupId) {
            await StoreOrder.updateMany(
                { groupId: order.groupId },
                { $set: { status: 'CANCELLED', fulfilment: 'CANCELLED' } }
            );
        }
        const groupOrders = order.groupId
            ? await StoreOrder.find({ groupId: order.groupId })
            : [order];
        for (const groupOrder of groupOrders) {
            const productId = groupOrder.product?.productId;
            const quantity = Number(groupOrder.pricing?.quantity || 0);
            if (productId && quantity > 0) {
                await Product.updateOne(
                    { _id: productId },
                    { $inc: { stock: quantity } }
                ).catch(() => {});
            }
        }

        // Discord: order cancelled by an admin
        notifyOrderEvent('cancelled', order.toObject(), { by: req.user?.email }).catch(() => {});
        pushNotification({
            audience: 'admin',
            title: 'Order cancelled',
            message: `Order ${order.orderId} was cancelled.`,
            type: 'order',
            link: '/admin/orders',
        }).catch(() => {});
        pushNotification({
            audience: 'user',
            userId: String(order.user || ''),
            title: 'Order cancelled',
            message: `Your order ${order.orderId} was cancelled.`,
            type: 'order',
            link: '/orders',
        }).catch(() => {});

        return res.status(200).json({ success: true, order });
    } catch (err) {
        console.log(`Cancel store order error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// ── Guest order tracking ────────────────────────────────────────────────
// GET /api/v1/store/track?reference=...&token=... (public)
// Tracking requires an opaque signed capability; no phone enumeration is allowed.
const trackStoreOrder = async (req, res) => {
    try {
        const reference = String(req.query.reference || req.query.groupId || '').trim();
        const token = String(req.query.token || req.get('x-tracking-token') || '').trim();
        if (!reference || !verifyTrackingToken(token, reference)) {
            return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });
        }

        const orders = await StoreOrder.find({ groupId: reference }).sort('createdAt');
        if (!orders.length) {
            return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });
        }

        const groups = {};
        orders.forEach((o) => {
            if (!groups[o.groupId]) groups[o.groupId] = [];
            groups[o.groupId].push(o);
        });

        const payload = Object.keys(groups).map((gid) => {
            const list = groups[gid];
            const itemsTotal = list.reduce((sum, o) => sum + o.pricing.total, 0);
            const deliveryCharge = list[0].delivery.charge;
            const coupon = list[0].payment?.coupon || null;
            const couponDiscount = Number(coupon?.discount) || 0;
            return {
                reference: gid,
                status: list.every((o) => o.status === 'APPROVED' || o.status === 'CANCELLED')
                    && list.some((o) => o.status === 'APPROVED') ? 'APPROVED'
                    : list.every((o) => o.status === 'CANCELLED') ? 'CANCELLED'
                        : 'PENDING_APPROVAL',
                fulfilment: list.some((o) => o.status === 'CANCELLED') ? 'CANCELLED'
                    : list.map((o) => o.fulfilment || 'PLACED')
                        .sort((a, b) => ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'].indexOf(a) - ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'].indexOf(b))[0],
                placedAt: list[0].createdAt,
                paymentMethod: list[0].payment.method === 'COD' ? 'COD' : 'Online payment',
                items: list.map((o) => ({
                    name: o.product.name,
                    image: o.product.image,
                    quantity: o.pricing.total ? Math.round(o.pricing.total / (o.pricing.sellingPrice || 1)) : 1,
                    sellingPrice: o.pricing.sellingPrice,
                    status: o.status,
                    fulfilment: o.fulfilment || 'PLACED',
                })),
                summary: { itemsTotal, deliveryCharge, grandTotal: itemsTotal + deliveryCharge, currency: 'BDT' },
            };
        });

        return res.status(200).json({ success: true, orders: payload });
    } catch (err) {
        console.log(`Track store order error: ${err.message}`);
        return res.status(404).json({ success: false, message: 'Tracking information is invalid.' });
    }
};

// ── Admin: update customer-facing fulfilment status ─────────────────────
// PUT /api/v1/admin/store/orders/:id/status   { fulfilment: 'CONFIRMED' }
const UPDATEABLE_FULFILMENT = ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'];

const updateFulfilmentStatus = async (req, res) => {
    try {
        const { fulfilment, paymentVerified } = req.body || {};
        const order = await StoreOrder.findById(req.params.id);
        if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });

        const previousFulfilment = order.fulfilment;
        let verifiedChanged = false;

        if (fulfilment !== undefined) {
            if (!UPDATEABLE_FULFILMENT.includes(fulfilment)) {
                return res.status(400).json({ success: false, message: 'Invalid status.' });
            }
            if (order.status === 'CANCELLED') {
                return res.status(400).json({ success: false, message: 'A cancelled order cannot change status.' });
            }
            order.fulfilment = fulfilment;
        }
        if (paymentVerified !== undefined) {
            verifiedChanged = order.payment.verified !== !!paymentVerified;
            order.payment.verified = !!paymentVerified;
            order.payment.verifiedAt = paymentVerified ? new Date() : undefined;
        }

        await order.save();

        // Discord: fulfilment change / payment verification (best-effort)
        if (fulfilment !== undefined && fulfilment !== previousFulfilment) {
            notifyOrderEvent('status', order.toObject(), {
                by: req.user?.email,
                status: `${previousFulfilment} → ${fulfilment}`,
            }).catch(() => {});
            pushNotification({
                audience: 'user',
                userId: String(order.user || ''),
                title: fulfilment === 'DELIVERED'
                    ? 'Order delivered'
                    : fulfilment === 'SHIPPED'
                        ? 'Order shipped'
                        : 'Order status updated',
                message: fulfilment === 'DELIVERED'
                    ? `Your order ${order.orderId} has been delivered.`
                    : fulfilment === 'SHIPPED'
                        ? `Your order ${order.orderId} is in delivery.`
                        : `Your order ${order.orderId} status changed to ${fulfilment}.`,
                type: 'order',
                link: '/orders',
            }).catch(() => {});
            pushNotification({
                audience: 'admin',
                title: fulfilment === 'DELIVERED'
                    ? 'Order delivered'
                    : fulfilment === 'SHIPPED'
                        ? 'Order shipped'
                        : 'Order status updated',
                message: `Order ${order.orderId} status changed to ${fulfilment}.`,
                type: 'order',
                link: '/admin/orders',
            }).catch(() => {});
        }
        if (verifiedChanged && order.payment.verified) {
            notifyOrderEvent('payment_verified', order.toObject(), { by: req.user?.email }).catch(() => {});
            pushNotification({
                audience: 'user',
                userId: String(order.user || ''),
                title: 'Payment verified',
                message: `Payment for order ${order.orderId} has been verified.`,
                type: 'order',
                link: '/orders',
            }).catch(() => {});
            pushNotification({
                audience: 'admin',
                title: 'Payment verification updated',
                message: `TrxID for order ${order.orderId} was verified by ${req.user?.email || 'admin'}.`,
                type: 'order',
                link: '/admin/orders',
            }).catch(() => {});
        }

        return res.status(200).json({ success: true, order });
    } catch (err) {
        console.log(`Update fulfilment status error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// Logged-in order detail, normalized to the existing user invoice shape.
const getMyStoreOrderDetail = async (req, res) => {
    try {
        const id = String(req.params.id || '').trim();
        let orders = await StoreOrder.find({ groupId: id }).sort('-createdAt');
        if (!orders.length) orders = await StoreOrder.find({ orderId: id }).sort('-createdAt');
        if (!orders.length) orders = await StoreOrder.find({ _id: id }).sort('-createdAt');
        if (!orders.length) {
            return res.status(404).json({ success: false, message: 'Order Not Found' });
        }

        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        const ownerId = orders.find((order) => order.user)?.user;
        if (!isAdmin && (!ownerId || String(ownerId) !== String(req.user._id))) {
            return res.status(403).json({ success: false, message: 'Not authorized to view this order' });
        }

        const list = orders;
        const itemsTotal = list.reduce((sum, order) => sum + order.pricing.total, 0);
        const deliveryCharge = list[0].delivery.charge;
        const coupon = list[0].payment?.coupon || null;
        const couponDiscount = Number(coupon?.discount) || 0;
        const status = list.every((order) => order.status === 'CANCELLED') ? 'CANCELLED'
            : list.every((order) => order.status === 'APPROVED' || order.status === 'CANCELLED')
                && list.some((order) => order.status === 'APPROVED') ? 'APPROVED'
                : 'PENDING_APPROVAL';
        const fulfilment = list[0].fulfilment || 'PLACED';
        const payload = {
            _id: list[0].groupId,
            groupId: list[0].groupId,
            orderId: list[0].orderId,
            createdAt: list[0].createdAt,
            status,
            orderStatus: status === 'CANCELLED' ? 'Cancelled'
                : fulfilment === 'DELIVERED' ? 'Delivered'
                    : fulfilment === 'SHIPPED' ? 'Shipped'
                        : 'Processing',
            shippingInfo: {
                address: list[0].customer.address || '',
                city: list[0].customer.district || '',
                state: list[0].customer.division || '',
                phoneNo: list[0].customer.phone || '',
                country: 'Bangladesh',
            },
            paymentInfo: {
                id: list[0].payment.transactionId || '',
                status: list[0].payment.verified
                    ? 'Paid'
                    : list[0].payment.method === 'COD' ? 'Pending' : 'Unverified',
            },
            payment: {
                method: list[0].payment.method,
                verified: !!list[0].payment.verified,
                transactionId: list[0].payment.transactionId || '',
            },
            paymentMethod: list[0].payment.method,
            coupon,
            couponDiscount,
            coupon,
            couponDiscount,
            orderItems: list.map((order) => ({
                name: order.product.name,
                price: order.pricing.sellingPrice,
                quantity: order.pricing.quantity,
                image: order.product.image,
                product: order.product.productId,
            })),
            totalPrice: itemsTotal - couponDiscount + deliveryCharge,
        };
        return res.status(200).json({ success: true, order: payload });
    } catch (err) {
        console.log(`Store order detail error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// ── Logged-in user: my store orders ─────────────────────────────────────
// GET /api/v1/store/my-orders  (requires login)
// Groups the user's store orders into one entry per checkout so the account
// page can list them alongside classic (account) orders.
const getMyStoreOrders = async (req, res) => {
    try {
        const orders = await StoreOrder.find({ user: req.user._id })
            .sort('-createdAt')
            .limit(200);

        const groups = {};
        orders.forEach((o) => {
            if (!groups[o.groupId]) groups[o.groupId] = [];
            groups[o.groupId].push(o);
        });

        const payload = Object.keys(groups).map((gid) => {
            const list = groups[gid];
            const itemsTotal = list.reduce((sum, o) => sum + o.pricing.total, 0);
            const deliveryCharge = list[0].delivery.charge;
            const allCancelled = list.every((o) => o.status === 'CANCELLED');
            const status = allCancelled ? 'CANCELLED'
                : list.every((o) => o.status === 'APPROVED' || o.status === 'CANCELLED')
                    && list.some((o) => o.status === 'APPROVED') ? 'APPROVED'
                    : 'PENDING_APPROVAL';
            const fulfilment = list.some((o) => o.status === 'CANCELLED') ? 'CANCELLED'
                : list.map((o) => o.fulfilment || 'PLACED')
                    .sort((a, b) => ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'].indexOf(a) - ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED'].indexOf(b))[0];
            return {
                _id: gid,
                groupId: gid,
                orderId: list[0].orderId || `TB-${String(gid).slice(-4).toUpperCase()}`,
                status,
                orderStatus: fulfilment === 'CANCELLED' ? 'Cancelled'
                    : fulfilment === 'DELIVERED' ? 'Delivered'
                        : fulfilment === 'SHIPPED' ? 'Shipped'
                            : 'Processing',
                fulfilment,
                placedAt: list[0].createdAt,
                createdAt: list[0].createdAt,
                payment: { method: list[0].payment.method, verified: !!list[0].payment.verified },
                paymentInfo: {
                    id: list[0].payment.transactionId || '',
                    status: list[0].payment.verified
                        ? 'Paid'
                        : list[0].payment.method === 'COD' ? 'Pending' : 'Unverified',
                },
                paymentMethod: list[0].payment.method,
                shippingInfo: {
                    address: list[0].customer.address || '',
                    city: list[0].customer.district || '',
                    state: list[0].customer.division || '',
                    phoneNo: list[0].customer.phone || '',
                    country: 'Bangladesh',
                },
                customer: list[0].customer,
                delivery: { zone: list[0].delivery.zone, charge: deliveryCharge },
                items: list.map((o) => ({
                    orderId: o._id,
                    name: o.product.name,
                    image: o.product.image,
                    quantity: o.pricing.quantity,
                    sellingPrice: o.pricing.sellingPrice,
                    status: o.status,
                    fulfilment: o.fulfilment || 'PLACED',
                })),
                orderItems: list.map((o) => ({
                    name: o.product.name,
                    price: o.pricing.sellingPrice,
                    quantity: o.pricing.quantity,
                    image: o.product.image,
                    product: o.product.productId,
                })),
                totalPrice: itemsTotal - couponDiscount + deliveryCharge,
                summary: { itemsTotal, couponDiscount, coupon: coupon?.code || '', deliveryCharge, grandTotal: itemsTotal - couponDiscount + deliveryCharge, currency: 'BDT' },
            };
        });

        return res.status(200).json({ success: true, orders: payload });
    } catch (err) {
        console.log(`My store orders error: ${err.message}`);
        return res.status(500).json({ success: false, message: err.message });
    }
};

module.exports = {
    getStoreConfig,
    createStoreOrder,
    getStoreOrderGroup,
    getStoreOrders,
    approveStoreOrder,
    cancelStoreOrder,
    trackStoreOrder,
    updateFulfilmentStatus,
    getMyStoreOrders,
    getMyStoreOrderDetail,
};
