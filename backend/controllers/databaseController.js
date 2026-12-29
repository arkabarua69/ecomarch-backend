const mysql = require('mysql2/promise');
const { getPool, quoteId } = require('../config/mysql');
const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const ErrorHandler = require('../utils/errorHandler');
const WebsiteConfig = require('../models/websiteConfigModel');
const { encrypt, decrypt } = require('../models/websiteConfigModel');
const {
    getDocumentModelForTable,
    normalizeCollectionTableName,
} = require('../models/mysqlDocumentModel');
const {
    getAsset,
    listAssets,
    countAssets,
    updateAssetMetadata,
    deleteAsset,
} = require('../models/imageAssetModel');
const { storeImageData } = require('../utils/databaseImages');

const IMAGE_ASSETS_TABLE = 'mysql_image_assets';
const MASKED_VALUE = '[REDACTED]';
const SENSITIVE_FIELD = /password|secret|token|api.?key|authorization|cookie|mongouri/i;
const SUPERADMIN_WRITE_TABLES = new Set([
    'mysql_users',
    'mysql_siteconfig',
    'mysql_siteconfigs',
    'mysql_websiteconfig',
    'mysql_websiteconfigs',
]);

const isPlainObject = (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const redactSensitiveFields = (value) => {
    if (Array.isArray(value)) return value.map(redactSensitiveFields);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_FIELD.test(key) ? MASKED_VALUE : redactSensitiveFields(item),
    ]));
};

const sanitizeDatabaseUpdates = (value, path = '') => {
    if (Array.isArray(value)) return value.map((item) => sanitizeDatabaseUpdates(item, path));
    if (!isPlainObject(value)) return value;
    const output = {};
    for (const [key, item] of Object.entries(value)) {
        if (!path && ['_id', 'id', 'createdAt', 'updatedAt'].includes(key)) continue;
        if (SENSITIVE_FIELD.test(key)) {
            if (item === MASKED_VALUE || (typeof item === 'string' && /^[•*]{4,}$/.test(item))) continue;
            throw new ErrorHandler('Sensitive fields must be changed from their dedicated settings page.', 400);
        }
        output[key] = sanitizeDatabaseUpdates(item, `${path}.${key}`);
    }
    return output;
};

const mergeDocumentUpdates = (current, updates) => {
    const merged = { ...current };
    for (const [key, value] of Object.entries(updates)) {
        merged[key] = isPlainObject(value) && isPlainObject(current[key])
            ? mergeDocumentUpdates(current[key], value)
            : value;
    }
    return merged;
};

const checkCollectionWriteAccess = (req, table, next) => {
    if (SUPERADMIN_WRITE_TABLES.has(table) && req.user?.role !== 'superadmin') {
        next(new ErrorHandler('Only a superadmin can change this collection.', 403));
        return false;
    }
    return true;
};

const findCollectionTable = async (value) => {
    let table;
    try {
        table = normalizeCollectionTableName(value);
    } catch {
        return null;
    }
    const [rows] = await getPool().execute(
        `SELECT TABLE_NAME AS name
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [table]
    );
    return rows.length ? table : null;
};

// GET /api/v1/admin/database/status
// Returns current connection status + masked URI + DB stats
const getDatabaseStatus = asyncErrorHandler(async (req, res, next) => {
    const pool = getPool();
    const connection = await pool.getConnection();
    await connection.query('SELECT 1');
    const [[tableStats]] = await connection.query(
        `SELECT COUNT(*) AS collections,
                COALESCE(SUM(TABLE_ROWS), 0) AS documents,
                COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS storageSize
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()`
    );
    const [[dbInfo]] = await connection.query('SELECT DATABASE() AS name');
    connection.release();

    const stats = {
        host: process.env.DB_HOST || 'mariadb',
        name: dbInfo.name,
        collections: tableStats.collections,
        documents: tableStats.documents,
        dataSize: tableStats.storageSize,
        storageSize: tableStats.storageSize,
    };

    res.status(200).json({
        success: true,
        status: 'connected',
        readyState: 1,
        currentUri: `${process.env.DB_HOST || 'mariadb'}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME || 'e-comarch'}`,
        stats,
    });
});

// POST /api/v1/admin/database/test
// Body: { host, port, user, password, database } or { uri } — test MySQL
const testConnection = asyncErrorHandler(async (req, res, next) => {
    let { host, port, user, password, database } = req.body;
    if (req.body.uri) {
        const match = String(req.body.uri).match(/^([^:/]+)(?::(\d+))?\/([^/?]+)$/);
        if (match) {
            host = match[1];
            port = match[2] || 3306;
            database = match[3];
        } else {
            host = req.body.uri;
            database = process.env.DB_NAME || 'e-comarch';
        }
    }
    if (!host || !database) return next(new ErrorHandler('MySQL host and database are required', 400));
    let connection;
    try {
        connection = await mysql.createConnection({
            host,
            port: Number(port || 3306),
            user: user || process.env.DB_USER,
            password: password || process.env.DB_PASSWORD,
            database,
            serverSelectionTimeoutMS: 8000,
            connectTimeoutMS: 8000,
        });
        const [[dbInfo]] = await connection.query('SELECT DATABASE() AS name');
        const [[tableStats]] = await connection.query(
            `SELECT COUNT(*) AS collections, COALESCE(SUM(TABLE_ROWS), 0) AS documents
             FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`
        );

        res.status(200).json({
            success: true,
            message: 'Connection successful',
            info: {
                host,
                name: dbInfo.name,
                collections: tableStats.collections,
                documents: tableStats.documents,
            },
        });
    } catch (err) {
        return next(new ErrorHandler(`Connection failed: ${err.message}`, 400));
    } finally {
        if (connection) await connection.end().catch(() => {});
    }
});

// PUT /api/v1/admin/database/uri
// MySQL connection settings are environment variables, not a stored URI.
const saveMongoUri = asyncErrorHandler(async (req, res, next) => {
    return next(new ErrorHandler('MySQL settings are environment variables (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME). Restart the server after updating them.', 400));
});

// POST /api/v1/admin/database/drop-collections
// Drops all documents from all collections (dangerous — confirmation required)
const dropCollections = asyncErrorHandler(async (req, res, next) => {
    const { confirm } = req.body;
    if (confirm !== 'DROP_ALL_DATA') {
        return next(new ErrorHandler('Confirmation text required: DROP_ALL_DATA', 400));
    }

    const pool = getPool();
    const [tables] = await pool.query(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'mysql_%'`
    );
    const dropped = [];
    for (const table of tables) {
        await pool.query(`TRUNCATE TABLE ${quoteId(table.name)}`);
        dropped.push(table.name);
    }

    res.status(200).json({
        success: true,
        message: `Cleared ${dropped.length} collections`,
        collections: dropped,
    });
});

// GET /api/v1/admin/database/backup
// Downloads a portable SQL backup of every application table.
const downloadBackup = asyncErrorHandler(async (req, res, next) => {
    const pool = getPool();
    const connection = await pool.getConnection();

    try {
        const [[dbInfo]] = await connection.query('SELECT DATABASE() AS name');
        const [tables] = await connection.query(
            `SELECT TABLE_NAME AS name
             FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = DATABASE()
             ORDER BY TABLE_NAME`
        );

        const escapeSql = (value) => {
            if (value === null || value === undefined) return 'NULL';
            if (typeof value === 'number' || typeof value === 'bigint') return String(value);
            if (typeof value === 'boolean') return value ? '1' : '0';
            if (value instanceof Date) return `'${value.toISOString().replace('T', ' ').slice(0, 19)}'`;
            return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\0/g, '\\0')}'`;
        };

        const lines = [
            '-- GeForce 69 database backup',
            `-- Database: ${dbInfo.name}`,
            `-- Created: ${new Date().toISOString()}`,
            'SET FOREIGN_KEY_CHECKS=0;',
            '',
        ];

        for (const table of tables) {
            const tableName = table.name;
            const [[createRow]] = await connection.query(`SHOW CREATE TABLE ${quoteId(tableName)}`);
            const createSql = createRow['Create Table'];
            lines.push(`DROP TABLE IF EXISTS ${quoteId(tableName)};`);
            lines.push(`${createSql};`);
            lines.push('');

            const [rows] = await connection.query(`SELECT * FROM ${quoteId(tableName)}`);
            if (!rows.length) continue;

            for (const row of rows) {
                const columns = Object.keys(row);
                const values = columns.map((column) => escapeSql(row[column]));
                lines.push(
                    `INSERT INTO ${quoteId(tableName)} (${columns.map(quoteId).join(', ')}) VALUES (${values.join(', ')});`
                );
            }
            lines.push('');
        }

        lines.push('SET FOREIGN_KEY_CHECKS=1;');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
        res.setHeader('Content-Type', 'application/sql; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="geforce-69-backup-${timestamp}.sql"`);
        res.status(200).send(lines.join('\n'));
    } finally {
        connection.release();
    }
});

// GET /api/v1/admin/database/collections
// Returns list of all collections with per-collection document count and size
const getCollections = asyncErrorHandler(async (req, res, next) => {
    const pool = getPool();
    const [cols] = await pool.query(
        `SELECT TABLE_NAME AS name, TABLE_ROWS AS \`count\`,
                DATA_LENGTH AS size, INDEX_LENGTH AS storageSize
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'mysql_%'
         ORDER BY TABLE_NAME`
    );
    const results = cols
        .filter((col) => String(col.name).startsWith('mysql_'))
        .map((col) => ({
            ...col,
            avgObjSize: col.count ? col.size / col.count : 0,
            indexes: 1,
        }));

    res.status(200).json({ success: true, collections: results });
});

// GET /api/v1/admin/database/refresh
// Re-reads the live collection list so the database manager can refresh safely.
const refreshDatabaseCollections = asyncErrorHandler(async (req, res, next) => {
    const pool = getPool();
    const [cols] = await pool.query(
        `SELECT TABLE_NAME AS name, TABLE_ROWS AS \`count\`,
                DATA_LENGTH AS size, INDEX_LENGTH AS storageSize
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'mysql_%'
         ORDER BY TABLE_NAME`
    );
    const collections = cols
        .filter((col) => String(col.name).startsWith('mysql_'))
        .map((col) => ({
            ...col,
            avgObjSize: col.count ? col.size / col.count : 0,
            indexes: 1,
        }));
    res.status(200).json({ success: true, collections });
});

// GET /api/v1/admin/database/collections/:name
// Returns paginated documents + field list for a collection
const getCollectionDocs = asyncErrorHandler(async (req, res, next) => {
    const { name } = req.params;
    const requestedPage = Number.parseInt(req.query.page, 10);
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(100, requestedLimit)
        : 20;
    const skip = (page - 1) * limit;
    const search = String(req.query.search || '').trim().slice(0, 100);
    const table = await findCollectionTable(name);
    if (!table) return next(new ErrorHandler('Collection not found', 404));

    let docs;
    let total;
    if (table === IMAGE_ASSETS_TABLE) {
        const [assets, count] = await Promise.all([
            listAssets({ limit, offset: skip, search }),
            countAssets({ search }),
        ]);
        docs = assets.map((asset) => ({
            _id: asset.id,
            filename: asset.filename,
            mime_type: asset.mime_type,
            created_at: asset.created_at,
            data: `/api/v1/images/${asset.id}`,
        }));
        total = count;
    } else {
        const Model = getDocumentModelForTable(table);
        let records = (await Model.find({}).sort('-createdAt').lean()).map(redactSensitiveFields);
        if (search) {
            const term = search.toLowerCase();
            records = records.filter((record) => JSON.stringify(record).toLowerCase().includes(term));
        }
        total = records.length;
        docs = records.slice(skip, skip + limit);
    }

    // Gather field names from every document on the current page so the table
    // can expose all available data instead of hiding it behind "+more".
    const fields = new Set();
    docs.forEach((doc) => Object.keys(doc).forEach((key) => fields.add(key)));

    res.status(200).json({
        success: true,
        collection: table,
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        fields: Array.from(fields),
        docs: docs.map((doc) => ({ ...doc, _id: String(doc._id) })),
    });
});

// POST /api/v1/admin/database/collections/:name
// Create a document through the registered document model.
const createCollectionDoc = asyncErrorHandler(async (req, res, next) => {
    const table = await findCollectionTable(req.params.name);
    if (!table) return next(new ErrorHandler('Collection not found', 404));
    if (!checkCollectionWriteAccess(req, table, next)) return;

    const body = req.body?.document || req.body?.doc || req.body;
    if (!isPlainObject(body)) {
        return next(new ErrorHandler('Document must be a JSON object', 400));
    }

    if (table === IMAGE_ASSETS_TABLE) {
        if (typeof body.dataUri !== 'string') {
            return next(new ErrorHandler('Image assets must be created with a valid dataUri.', 400));
        }
        try {
            const filename = typeof body.filename === 'string' ? body.filename.trim().slice(0, 255) : 'image';
            const imageUrl = await storeImageData(body.dataUri, filename || 'image');
            const id = imageUrl.split('/').pop();
            const asset = await getAsset(id);
            return res.status(201).json({
                success: true,
                message: 'Document created',
                doc: { _id: id, filename: asset.filename, mime_type: asset.mime_type, data: imageUrl },
            });
        } catch (error) {
            return next(new ErrorHandler(error.message, 400));
        }
    }

    const Model = getDocumentModelForTable(table);
    const safeBody = sanitizeDatabaseUpdates(body);
    const created = await Model.create(safeBody);
    const document = typeof created.toObject === 'function' ? created.toObject() : created;
    return res.status(201).json({
        success: true,
        message: 'Document created',
        doc: redactSensitiveFields(document),
    });
});

// PUT /api/v1/admin/database/collections/:name/:id
// Update a document through the registered document model.
const updateCollectionDoc = asyncErrorHandler(async (req, res, next) => {
    const { name, id } = req.params;
    const updates = req.body?.document || req.body?.doc || req.body;
    if (!isPlainObject(updates)) {
        return next(new ErrorHandler('Update body must be a JSON object', 400));
    }
    const table = await findCollectionTable(name);
    if (!table) return next(new ErrorHandler('Collection not found', 404));
    if (!checkCollectionWriteAccess(req, table, next)) return;

    if (table === IMAGE_ASSETS_TABLE) {
        const allowedImageFields = new Set(['filename', '_id', 'id', 'mime_type', 'created_at', 'data']);
        if (Object.keys(updates).some((key) => !allowedImageFields.has(key))) {
            return next(new ErrorHandler('Only the image filename can be edited here.', 400));
        }
        if (typeof updates.filename !== 'string') {
            return next(new ErrorHandler('A new filename is required.', 400));
        }
        const asset = await updateAssetMetadata(id, updates);
        if (!asset) return next(new ErrorHandler('Document not found', 404));
        return res.status(200).json({
            success: true,
            message: 'Document updated',
            doc: {
                _id: asset.id,
                filename: asset.filename,
                mime_type: asset.mime_type,
                created_at: asset.created_at,
                data: `/api/v1/images/${asset.id}`,
            },
        });
    }

    const Model = getDocumentModelForTable(table);
    const document = await Model.findById(id);
    if (!document) return next(new ErrorHandler('Document not found', 404));
    const safeUpdates = sanitizeDatabaseUpdates(updates);
    if (!Object.keys(safeUpdates).length) {
        return next(new ErrorHandler('At least one editable field is required', 400));
    }
    const current = typeof document.toObject === 'function' ? document.toObject() : { ...document };
    document.set(mergeDocumentUpdates(current, safeUpdates));
    await document.save();
    const saved = typeof document.toObject === 'function' ? document.toObject() : document;
    return res.status(200).json({
        success: true,
        message: 'Document updated',
        doc: redactSensitiveFields(saved),
    });
});

// DELETE /api/v1/admin/database/collections/:name/:id
// Delete a single document from a collection
const deleteCollectionDoc = asyncErrorHandler(async (req, res, next) => {
    const { name, id } = req.params;
    const table = await findCollectionTable(name);
    if (!table) return next(new ErrorHandler('Collection not found', 404));
    if (!checkCollectionWriteAccess(req, table, next)) return;

    if (table === IMAGE_ASSETS_TABLE) {
        if (!await deleteAsset(id)) return next(new ErrorHandler('Document not found', 404));
    } else {
        const Model = getDocumentModelForTable(table);
        if (!await Model.findByIdAndDelete(id)) {
            return next(new ErrorHandler('Document not found', 404));
        }
    }

    return res.status(200).json({ success: true, message: 'Document deleted' });
});

// POST /api/v1/admin/database/collections
// Create a new empty collection
const createCollection = asyncErrorHandler(async (req, res, next) => {
    const { name } = req.body || {};
    let table;
    try {
        table = normalizeCollectionTableName(name);
    } catch {
        return next(new ErrorHandler('Invalid collection name (letters, digits, underscores only, must not start with a digit)', 400));
    }
    if (table === IMAGE_ASSETS_TABLE) {
        return next(new ErrorHandler('The image asset collection is managed by the image library.', 400));
    }
    if (!checkCollectionWriteAccess(req, table, next)) return;
    const Model = getDocumentModelForTable(table);
    await Model.ensureTable();

    res.status(201).json({
        success: true,
        message: `Collection "${table}" is ready`,
        name: table,
    });
});

module.exports = {
    getDatabaseStatus, testConnection, saveMongoUri, dropCollections,
    downloadBackup, getCollections, getCollectionDocs, createCollectionDoc,
    updateCollectionDoc, deleteCollectionDoc, createCollection, refreshDatabaseCollections,
};
