const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const Order = require('../models/orderModel');
const Product = require('../models/productModel');
const ErrorHandler = require('../utils/errorHandler');
const sendEmail = require('../utils/sendEmail');
const { notifyOrderEvent } = require('../utils/discordNotify');
const { pushNotification } = require('../utils/notificationService');
const StoreOrder = require('../models/storeOrderModel');
const { v4: uuidv4 } = require('uuid');

// Create New Order
exports.newOrder = asyncErrorHandler(async (req, res, next) => {
    const body = req.body;
    const { shippingInfo, orderItems, paymentInfo, paymentMethod } = body;

    if (!shippingInfo || !Array.isArray(orderItems) || !orderItems.length) {
        return next(new ErrorHandler("Missing required order fields", 400));
    }

    if (!paymentInfo || !paymentInfo.id || !paymentInfo.status) {
        return next(new ErrorHandler("Missing payment information", 400));
    }

    const productIds = orderItems.map((item) => item.product);
    const products = await Product.find({ _id: { $in: productIds } });
    const safeOrderItems = [];
    let serverTotal = 0;

    for (const item of orderItems) {
        const product = products.find((candidate) => String(candidate._id) === String(item.product));
        const quantity = Number(item.quantity);
        if (!product) {
            return next(new ErrorHandler("One or more products could not be found", 400));
        }
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
            return next(new ErrorHandler("Quantity must be a whole number between 1 and 10", 400));
        }
        if (Number(product.stock) < quantity) {
            return next(new ErrorHandler(`${product.name} does not have enough stock`, 409));
        }

        const price = Number(product.price);
        if (!Number.isFinite(price) || price < 0) {
            return next(new ErrorHandler(`${product.name} has an invalid price`, 400));
        }
        safeOrderItems.push({
            name: product.name,
            price,
            quantity,
            image: product.images && product.images[0] ? product.images[0].url : '',
            product: product._id,
        });
        serverTotal += price * quantity;
    }

    const legacyOrderId = `GV-${uuidv4().replace(/-/g, '').slice(-12).toUpperCase()}`;
    const groupId = uuidv4();

    const district = String(shippingInfo.city || '').trim();
    const zone = district && district !== 'Dhaka' ? 'outside-dhaka' : 'inside-dhaka';
    let deliveryCharge = zone === 'inside-dhaka' ? 70 : 130;
    try {
        const SiteConfig = require('../models/siteConfigModel');
        const settings = await SiteConfig.findOne().sort('-updatedAt');
        if (settings?.delivery) {
            deliveryCharge = zone === 'inside-dhaka'
                ? Number(settings.delivery.insideDhaka) || 70
                : Number(settings.delivery.outsideDhaka) || 130;
        }
    } catch (_) { /* Use delivery defaults if settings are unavailable. */ }

    const created = await StoreOrder.insertMany(safeOrderItems.map((item) => ({
        groupId,
        orderId: legacyOrderId,
        user: req.user._id,
        product: {
            productId: item.product,
            name: item.name,
            image: item.image,
        },
        customer: {
            name: req.user.name,
            phone: String(shippingInfo.phoneNo || ''),
            address: shippingInfo.address || '',
            division: shippingInfo.state || '',
            district,
            area: '',
        },
        payment: {
            method: paymentMethod || 'COD',
            transactionId: String(paymentInfo.id || ''),
            verified: paymentMethod !== 'COD' ? paymentInfo.status === 'paid' : false,
        },
        delivery: {
            zone,
            charge: deliveryCharge,
            paidByCustomer: paymentMethod !== 'COD',
        },
        pricing: {
            quantity: item.quantity,
            sellingPrice: item.price,
            total: item.price * item.quantity,
        },
        status: 'PENDING_APPROVAL',
        fulfilment: 'PLACED',
    })));

    for (const item of safeOrderItems) {
        await updateStock(item.product, item.quantity);
    }

    // Send confirmation email — non-blocking, don't fail order on email error
    sendEmail({
        email: req.user.email,
        templateId: process.env.SENDGRID_ORDER_TEMPLATEID,
        data: {
            name: req.user.name,
            shippingInfo,
            orderItems,
            totalPrice: serverTotal,
            oid: legacyOrderId,
        },
    }).catch((err) => {
        console.error(`Order confirmation email failed for order ${legacyOrderId}:`, err.message);
    });

    // Discord: new order (best-effort, non-blocking)
    notifyOrderEvent('created', {
        _id: groupId,
        groupId,
        orderId: legacyOrderId,
        customer: { ...shippingInfo, name: req.user.name, email: req.user.email },
        pricing: { quantity: safeOrderItems.reduce((sum, item) => sum + item.quantity, 0), total: serverTotal },
    }).catch(() => {});
    pushNotification({
        audience: 'admin',
        title: 'New order received',
        message: `${req.user.name || 'A customer'} placed order #${legacyOrderId}`,
        type: 'order',
        link: '/admin/orders',
    });
    pushNotification({
        audience: 'user',
        userId: req.user._id,
        title: 'Order placed',
        message: `Your order #${legacyOrderId} was placed successfully.`,
        type: 'order',
        link: '/orders',
    });

    res.status(201).json({
        success: true,
        orderId: legacyOrderId,
        groupId,
        orderIds: created.map((entry) => entry._id),
    });
});

// Get Single Order Details
exports.getSingleOrderDetails = asyncErrorHandler(async (req, res, next) => {
    const order = await Order.findById(req.params.id).populate("user", "name email");
    if (!order) {
        return next(new ErrorHandler("Order Not Found", 404));
    }
    // Only the owner (or an admin) may read an order — prevents IDOR.
    const isOwner = order.user && String(order.user._id) === String(req.user._id);
    const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
    if (!isOwner && !isAdmin) {
        return next(new ErrorHandler("Not authorized to view this order", 403));
    }
    res.status(200).json({
        success: true,
        order,
    });
});

// Get Logged-In User's Orders
exports.myOrders = asyncErrorHandler(async (req, res, next) => {
    const orders = await Order.find({ user: req.user._id }).sort('-createdAt');
    res.status(200).json({
        success: true,
        orders,
    });
});

// Get All Orders — ADMIN
exports.getAllOrders = asyncErrorHandler(async (req, res, next) => {
    // Newest first + buyer details so the admin list can show name/email.
    const orders = await Order.find().sort('-createdAt').populate('user', 'name email avatar');
    const totalAmount = orders.reduce((sum, o) => sum + o.totalPrice, 0);

    res.status(200).json({
        success: true,
        orders,
        totalAmount,
    });
});

// Update Order Status — ADMIN
exports.updateOrder = asyncErrorHandler(async (req, res, next) => {
    const order = await Order.findById(req.params.id);
    if (!order) {
        return next(new ErrorHandler("Order Not Found", 404));
    }

    if (order.orderStatus === "Delivered") {
        return next(new ErrorHandler("This order has already been delivered", 400));
    }

    const { status } = req.body;
    if (!status) {
        return next(new ErrorHandler("Order status is required", 400));
    }

    if (status === "Shipped") {
        order.shippedAt = Date.now();
    }

    order.orderStatus = status;

    if (status === "Delivered") {
        order.deliveredAt = Date.now();
    }

    await order.save({ validateBeforeSave: false });

    // Discord: order status changed (best-effort)
    notifyOrderEvent('status', { ...order.toObject(), customer: { name: order.shippingInfo?.address, phone: order.shippingInfo?.phoneNo } }, {
        by: req.user?.email,
        status: `Processing → ${status}`,
    }).catch(() => {});
    pushNotification({
        audience: 'user',
        userId: order.user,
        title: 'Order status updated',
        message: `Order #${String(order._id).slice(-6).toUpperCase()} is now ${status}.`,
        type: 'order',
        link: `/order_details/${order._id}`,
    });

    res.status(200).json({ success: true });
});

async function updateStock(id, quantity) {
    const product = await Product.findById(id);
    if (!product) {
        throw new Error(`updateStock: Product ${id} not found`);
    }
    if (Number(product.stock) < quantity) {
        throw new Error(`updateStock: insufficient stock for product ${id}`);
    }
    product.stock = Number(product.stock) - quantity;
    await product.save({ validateBeforeSave: false });
}

// Delete Order — ADMIN
exports.deleteOrder = asyncErrorHandler(async (req, res, next) => {
    const order = await Order.findById(req.params.id);
    if (!order) {
        return next(new ErrorHandler("Order Not Found", 404));
    }

    const snapshot = order.toObject();
    await order.deleteOne();

    // Discord: order deleted (best-effort)
    notifyOrderEvent('cancelled', { ...snapshot, customer: { name: snapshot.shippingInfo?.address, phone: snapshot.shippingInfo?.phoneNo } }, {
        by: req.user?.email,
        status: 'deleted',
    }).catch(() => {});

    res.status(200).json({
        success: true,
        message: "Order deleted successfully",
    });
});
