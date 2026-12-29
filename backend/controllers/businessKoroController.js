const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const ErrorHandler = require('../utils/errorHandler');
const Product = require('../models/productModel');
const WebsiteConfig = require('../models/websiteConfigModel');
const { request, calculatePrice, slugify, getConfig } = require('../utils/businessKoro');

let syncRunning = false;

const getStatus = asyncErrorHandler(async (req, res) => {
    const config = await getConfig();
    res.status(200).json({
        success: true,
        configured: !!config.apiKey,
        enabled: !!config.enabled,
        running: syncRunning,
        config: {
            enabled: !!config.enabled,
            domain: config.domain || '',
            apiOrigin: config.apiOrigin || 'https://api.businesskoro.com/api/v1/storefront',
            syncIntervalHours: config.syncIntervalHours || 6,
            marginMode: config.marginMode || 'suggested',
            fixedMargin: config.fixedMargin || 0,
            percentMargin: config.percentMargin || 0,
            autoOrder: !!config.autoOrder,
            deliveryPaidByCustomer: config.deliveryPaidByCustomer !== false,
            lastSyncAt: config.lastSyncAt || null,
            lastSyncStatus: config.lastSyncStatus || '',
            lastSyncSummary: config.lastSyncSummary || null,
            nextSyncAt: config.nextSyncAt || null,
        },
    });
});

const testConnection = asyncErrorHandler(async (req, res) => {
    const data = await request('/products');
    res.status(200).json({
        success: true,
        productCount: Array.isArray(data.data) ? data.data.length : 0,
        deliveryCharges: data.deliveryCharges || null,
        features: data.features || null,
    });
});

const syncProducts = async ({ dryRun = false } = {}) => {
    if (syncRunning) return { success: false, skipped: true, message: 'Sync already running' };
    syncRunning = true;

    const startedAt = new Date();
    const summary = { created: 0, updated: 0, failed: 0, deactivated: 0, failedIds: [] };

    try {
        const config = await getConfig();
        const data = await request('/products');
        const products = Array.isArray(data.data) ? data.data : [];

        const activeSupplierIds = new Set(products.map((source) => String(source.id)).filter(Boolean));

        for (const source of products) {
            try {
                if (!source.id || !source.name) throw new Error('Missing supplier id or name');

                const price = calculatePrice(source, config);
                const images = (source.images || []).filter(Boolean).map((url, index) => ({
                    public_id: `businesskoro:${source.id}:${index}`,
                    url,
                }));
                const variants = (source.variants || []).map((variant) => ({
                    color: variant.color || null,
                    size: variant.size || null,
                    inStock: !!variant.inStock,
                    stock: variant.inStock ? 1 : 0,
                }));

                const stock = source.inStock ? Math.max(1, variants.filter((v) => v.inStock).length) : 0;
                const existing = await Product.findOne({
                    $or: [
                        { supplierId: String(source.id) },
                        { supplierSku: String(source.id) },
                    ],
                }).lean();

                if (dryRun) {
                    if (existing) summary.updated += 1;
                    else summary.created += 1;
                    continue;
                }

                if (existing) {
                    await Product.findByIdAndUpdate(existing._id, { $set: {
                        name: source.name,
                        description: source.description || existing.description || '',
                        images: images.length ? images : existing.images,
                        price,
                        cuttedPrice: price,
                        stock,
                        category: existing.category || 'General',
                        supplierId: String(source.id),
                        supplierSku: String(source.id),
                        bkCostPrice: Number(source.costPrice) || 0,
                        bkPackagingCost: Number(source.packagingCost) || 0,
                        variants,
                        source: 'businesskoro',
                        updatedBySupplierAt: new Date().toISOString(),
                    } }, { new: true });
                    summary.updated += 1;
                } else {
                    await Product.create({
                        name: source.name,
                        description: source.description || '',
                        images,
                        price,
                        cuttedPrice: price,
                        stock,
                        category: 'General',
                        brand: { name: 'Generic', logo: { public_id: '', url: '' } },
                        supplierId: String(source.id),
                        supplierSku: String(source.id),
                        bkCostPrice: Number(source.costPrice) || 0,
                        bkPackagingCost: Number(source.packagingCost) || 0,
                        variants,
                        source: 'businesskoro',
                        createdAt: startedAt.toISOString(),
                        updatedBySupplierAt: startedAt.toISOString(),
                    });
                    summary.created += 1;
                }
            } catch (error) {
                summary.failed += 1;
                summary.failedIds.push(String(source.id || 'unknown'));
            }
        }

        if (!dryRun && activeSupplierIds.size) {
            const staleProducts = await Product.find({ source: 'businesskoro' }).lean();
            for (const stale of staleProducts) {
                const supplierId = String(stale.supplierId || stale.supplierSku || '');
                if (supplierId && !activeSupplierIds.has(supplierId) && Number(stale.stock) !== 0) {
                    await Product.findByIdAndUpdate(stale._id, { $set: {
                        stock: 0,
                        updatedBySupplierAt: startedAt.toISOString(),
                    } }, { new: true });
                    summary.deactivated += 1;
                }
            }
        }

        const currentConfig = await WebsiteConfig.getCurrentConfig();
        if (!currentConfig.businessKoro) currentConfig.businessKoro = {};
        currentConfig.businessKoro.lastSyncAt = startedAt;
        currentConfig.businessKoro.lastSyncStatus = summary.failed ? 'partial' : 'success';
        currentConfig.businessKoro.lastSyncSummary = summary;
        const interval = Number(currentConfig.businessKoro.syncIntervalHours) || 6;
        currentConfig.businessKoro.nextSyncAt = new Date(Date.now() + interval * 60 * 60 * 1000);
        await currentConfig.save();

        return { success: true, ...summary, productCount: products.length, dryRun, startedAt };
    } catch (error) {
        const currentConfig = await WebsiteConfig.getCurrentConfig();
        if (!currentConfig.businessKoro) currentConfig.businessKoro = {};
        currentConfig.businessKoro.lastSyncAt = startedAt;
        currentConfig.businessKoro.lastSyncStatus = 'failed';
        currentConfig.businessKoro.lastSyncSummary = { error: error.message };
        await currentConfig.save();
        throw error;
    } finally {
        syncRunning = false;
    }
};

const syncNow = asyncErrorHandler(async (req, res) => {
    const result = await syncProducts({ dryRun: req.body?.dryRun === true });
    res.status(200).json(result);
});

const syncDryRun = asyncErrorHandler(async (req, res) => {
    const result = await syncProducts({ dryRun: true });
    res.status(200).json(result);
});

module.exports = { getStatus, testConnection, syncNow, syncDryRun, syncProducts, getSyncRunning: () => syncRunning }; 
