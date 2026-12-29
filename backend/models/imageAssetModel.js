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

const listAssets = async ({ limit = 100, offset = 0, search = '' } = {}) => {
    await ensureTable();
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 100));
    const safeOffset = Math.max(0, Math.trunc(Number(offset)) || 0);
    const term = String(search).trim().slice(0, 100);
    const where = term ? ' WHERE id LIKE ? OR filename LIKE ? OR mime_type LIKE ?' : '';
    const params = term
        ? [`%${term}%`, `%${term}%`, `%${term}%`, safeLimit, safeOffset]
        : [safeLimit, safeOffset];
    const [rows] = await getPool().execute(
        `SELECT id, filename, mime_type, created_at
         FROM ${quoteId(table)}
         ${where}
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`,
        params
    );
    return rows;
};

const countAssets = async ({ search = '' } = {}) => {
    await ensureTable();
    const term = String(search).trim().slice(0, 100);
    const where = term ? ' WHERE id LIKE ? OR filename LIKE ? OR mime_type LIKE ?' : '';
    const params = term ? [`%${term}%`, `%${term}%`, `%${term}%`] : [];
    const [[result]] = await getPool().execute(
        `SELECT COUNT(*) AS total FROM ${quoteId(table)}${where}`,
        params
    );
    return Number(result.total);
};

const updateAssetMetadata = async (id, updates = {}) => {
    await ensureTable();
    const filename = String(updates.filename || '').trim().slice(0, 255);
    const [result] = await getPool().execute(
        `UPDATE ${quoteId(table)} SET filename = ? WHERE id = ?`,
        [filename, String(id)]
    );
    return result.affectedRows ? getAsset(id) : null;
};

const deleteAsset = async (id) => {
    await ensureTable();
    const [result] = await getPool().execute(
        `DELETE FROM ${quoteId(table)} WHERE id = ?`,
        [String(id)]
    );
    return result.affectedRows > 0;
};

module.exports = { createAsset, getAsset, listAssets, countAssets, updateAssetMetadata, deleteAsset };
