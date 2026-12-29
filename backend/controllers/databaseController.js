const mysql = require('mysql2/promise');
const { getPool, quoteId } = require('../config/mysql');
const asyncErrorHandler = require('../middlewares/asyncErrorHandler');
const ErrorHandler = require('../utils/errorHandler');
const WebsiteConfig = require('../models/websiteConfigModel');
const { encrypt, decrypt } = require('../models/websiteConfigModel');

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
        res.setHeader('Content-Disposition', `attachment; filename="geforce69-backup-${timestamp}.sql"`);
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
    const results = cols.map((col) => ({ ...col, avgObjSize: col.count ? col.size / col.count : 0, indexes: 1 }));

    res.status(200).json({ success: true, collections: results });
});

// GET /api/v1/admin/database/collections/:name
// Returns paginated documents + field list for a collection
const getCollectionDocs = asyncErrorHandler(async (req, res, next) => {
    const { name } = req.params;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const search = req.query.search || '';

    const pool = getPool();
    const table = quoteId(name);
    const isImageAssets = name === 'mysql_image_assets';
    let rows;
    let countRow;

    if (isImageAssets) {
        const where = search
            ? ' WHERE id LIKE ? OR filename LIKE ? OR mime_type LIKE ?'
            : '';
        const searchParams = search
            ? [`%${search}%`, `%${search}%`, `%${search}%`]
            : [];
        const params = [...searchParams, limit, skip];
        [rows] = await pool.query(
            `SELECT id, filename, mime_type, created_at
             FROM ${table}${where}
             ORDER BY created_at DESC LIMIT ? OFFSET ?`,
            params
        );
        [[countRow]] = await pool.query(
            `SELECT COUNT(*) AS total FROM ${table}${where}`,
            searchParams
        );
    } else {
        const where = search ? ' WHERE CAST(data AS CHAR) LIKE ?' : '';
        const params = search ? [`%${search}%`, limit, skip] : [limit, skip];
        [rows] = await pool.query(
            `SELECT id, data FROM ${table}${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
            params
        );
        [[countRow]] = await pool.query(
            `SELECT COUNT(*) AS total FROM ${table}${where}`,
            search ? [`%${search}%`] : []
        );
    }

    const docs = isImageAssets
        ? rows.map((row) => ({
            _id: row.id,
            filename: row.filename,
            mime_type: row.mime_type,
            created_at: row.created_at,
            data: `/api/v1/images/${row.id}`,
        }))
        : rows.map((row) => typeof row.data === 'string' ? JSON.parse(row.data) : row.data);
    const total = countRow.total;

    // Gather field names from every document on the current page so the table
    // can expose all available data instead of hiding it behind "+more".
    const fields = new Set();
    docs.forEach(doc => Object.keys(doc).forEach(k => fields.add(k)));

    res.status(200).json({
        success: true,
        collection: name,
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        fields: Array.from(fields),
        docs: docs.map(d => ({ ...d, _id: String(d._id) })),
    });
});

// PUT /api/v1/admin/database/collections/:name/:id
// Update a document in a collection by its _id (admin only)
const updateCollectionDoc = asyncErrorHandler(async (req, res, next) => {
    const { name, id } = req.params;
    const updates = req.body;

    if (!updates || typeof updates !== 'object') {
        return next(new ErrorHandler('Update body must be a JSON object', 400));
    }

    // Strip _id from updates (cannot overwrite _id)
    delete updates._id;

    const pool = getPool();
    const table = quoteId(name);
    const [[existing]] = await pool.query(`SELECT data FROM ${table} WHERE id = ?`, [id]);
    if (!existing) return next(new ErrorHandler('Document not found', 404));
    const current = typeof existing.data === 'string' ? JSON.parse(existing.data) : existing.data;
    const result = { ...current, ...updates, _id: id };
    await pool.execute(`UPDATE ${table} SET data = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`, [JSON.stringify(result), id]);

    res.status(200).json({
        success: true,
        message: 'Document updated',
        doc: { ...result, _id: result._id.toString() },
    });
});

// DELETE /api/v1/admin/database/collections/:name/:id
// Delete a single document from a collection
const deleteCollectionDoc = asyncErrorHandler(async (req, res, next) => {
    const { name, id } = req.params;
    const pool = getPool();
    const [result] = await pool.execute(`DELETE FROM ${quoteId(name)} WHERE id = ?`, [id]);
    if (result.affectedRows === 0) {
        return next(new ErrorHandler('Document not found', 404));
    }

    res.status(200).json({ success: true, message: 'Document deleted' });
});

// POST /api/v1/admin/database/collections
// Create a new empty collection
const createCollection = asyncErrorHandler(async (req, res, next) => {
    const { name } = req.body;
    if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        return next(new ErrorHandler('Invalid collection name (letters, digits, underscores only, must not start with a digit)', 400));
    }

    const pool = getPool();
    const tableName = `mysql_${name}`;
    await pool.query(
        `CREATE TABLE IF NOT EXISTS ${quoteId(tableName)} (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            data JSON NOT NULL,
            created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );

    res.status(201).json({
        success: true,
        message: `Collection "${name}" created successfully`,
        name,
    });
});

module.exports = {
    getDatabaseStatus, testConnection, saveMongoUri, dropCollections,
    downloadBackup, getCollections, getCollectionDocs, updateCollectionDoc, deleteCollectionDoc, createCollection,
};
