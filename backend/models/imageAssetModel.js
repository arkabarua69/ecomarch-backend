const crypto = require('crypto');
const { getPool, quoteId } = require('../config/mysql');

const table = 'mysql_image_assets';

const ensureTable = async () => {
    await getPool().query(
        `CREATE TABLE IF NOT EXISTS ${quoteId(table)} (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            filename VARCHAR(255) NOT NULL DEFAULT '',
            mime_type VARCHAR(100) NOT NULL,
            data LONGBLOB NOT NULL,
            created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            INDEX idx_created_at (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
};

const createAsset = async ({ filename = '', mimeType, data }) => {
    await ensureTable();
    const id = crypto.randomUUID();
    await getPool().execute(
        `INSERT INTO ${quoteId(table)} (id, filename, mime_type, data) VALUES (?, ?, ?, ?)`,
        [id, filename, mimeType, data]
    );
    return id;
};

const getAsset = async (id) => {
    await ensureTable();
    const [rows] = await getPool().execute(
        `SELECT id, filename, mime_type, data, created_at FROM ${quoteId(table)} WHERE id = ? LIMIT 1`,
        [id]
    );
    return rows[0] || null;
};

const listAssets = async ({ limit = 100 } = {}) => {
    await ensureTable();
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const [rows] = await getPool().execute(
        `SELECT id, filename, mime_type, created_at
         FROM ${quoteId(table)}
         ORDER BY created_at DESC
         LIMIT ${safeLimit}`
    );
    return rows;
};

module.exports = { createAsset, getAsset, listAssets };
