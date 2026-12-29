const mysql = require('mysql2/promise');
const fs = require('node:fs');

const isProduction = process.env.NODE_ENV === 'production';
const productionRequired = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];

if (isProduction) {
    const missing = productionRequired.filter((key) => !String(process.env[key] || '').trim());
    if (missing.length) {
        throw new Error(`Missing production database environment variables: ${missing.join(', ')}`);
    }
}

const DB_CONFIG = {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'techbazar',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'techbazar',
    charset: 'utf8mb4',
    connectionLimit: 10,
    ssl: process.env.DB_SSL_CA_PATH
        ? { ca: fs.readFileSync(process.env.DB_SSL_CA_PATH, 'utf8'), rejectUnauthorized: true }
        : undefined,
};

let pool;

const getPool = () => {
    if (!pool) pool = mysql.createPool(DB_CONFIG);
    return pool;
};

const quoteId = (value) => '`' + String(value).replace(/`/g, '``') + '`';

const connectDatabase = async () => {
    const db = getPool();
    const connection = await db.getConnection();
    await connection.query('SELECT 1');
    connection.release();
    console.log(`MariaDB/MySQL Connected ✓ (${DB_CONFIG.host}:${DB_CONFIG.port}/${DB_CONFIG.database})`);
};

module.exports = { getPool, connectDatabase, quoteId };
