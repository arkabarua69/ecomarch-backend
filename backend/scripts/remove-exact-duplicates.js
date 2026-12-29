/* eslint-disable no-console */
const path = require('path');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '..', 'config', 'config.env') });

const mongoose = require('../models/mongooseCompat');
const Product = require('../models/productModel');

const APPLY = process.argv.includes('--apply');

const normalizeName = (value) => String(value || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9\u0980-\u09FF]+/g, ' ')
    .trim();

const normalizeSku = (value) => String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-');

(async () => {
    await mongoose.connect();
    const products = await Product.find({}).lean();
    const nameGroups = new Map();
    const skuGroups = new Map();

    for (const product of products) {
        const name = normalizeName(product.name);
        if (name) {
            if (!nameGroups.has(name)) nameGroups.set(name, []);
            nameGroups.get(name).push(product);
        }

        const sku = normalizeSku(product.supplierSku || product.supplierId || '');
        if (sku) {
            if (!skuGroups.has(sku)) skuGroups.set(sku, []);
            skuGroups.get(sku).push(product);
        }
    }

    const deleteIds = new Set();

    for (const rows of nameGroups.values()) {
        if (rows.length < 2) continue;
        rows.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
        rows.slice(1).forEach((row) => deleteIds.add(String(row._id)));
    }

    for (const rows of skuGroups.values()) {
        if (rows.length < 2) continue;
        rows.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
        rows.slice(1).forEach((row) => deleteIds.add(String(row._id)));
    }

    console.log(`Products: ${products.length}`);
    console.log(`Exact duplicate rows: ${deleteIds.size}`);

    if (APPLY) {
        let deleted = 0;
        for (const id of deleteIds) {
            const result = await Product.deleteOne({ _id: id });
            deleted += Number(result.deletedCount || 0);
        }
        console.log(`Deleted: ${deleted}`);
        console.log(`Remaining: ${await Product.countDocuments({})}`);
    } else {
        console.log('Dry run only. Re-run with --apply to delete.');
    }

    await mongoose.disconnect();
})().catch((error) => {
    console.error('FAILED:', error.message);
    process.exit(1);
});
