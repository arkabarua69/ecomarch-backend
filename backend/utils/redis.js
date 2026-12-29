const isProduction = process.env.NODE_ENV === 'production';

let client = null;
let RedisStore = null;
let Redis = null;

const loadRedis = () => {
    if (client) return client;
    const url = String(process.env.REDIS_URL || '').trim();
    if (!url) {
        if (isProduction) throw new Error('REDIS_URL is required in production');
        console.warn('[redis] REDIS_URL is not set; using process-local dev cache/rate-limit fallback');
        return null;
    }

    try {
        Redis = require('ioredis');
        ({ RedisStore } = require('rate-limit-redis'));
        client = new Redis(url, {
            maxRetriesPerRequest: 2,
            enableReadyCheck: true,
            lazyConnect: true,
        });
        client.connect().catch((error) => {
            console.error('[redis] connection failed:', error.message);
            client = null;
        });
    } catch (error) {
        if (isProduction) throw new Error(`Redis dependencies unavailable: ${error.message}`);
        console.warn('[redis] Redis dependencies unavailable; using dev fallback');
        return null;
    }
    return client;
};

const getRedis = () => loadRedis();

const pingRedis = async () => {
    const redis = getRedis();
    if (!redis) return { ok: isProduction ? false : true, mode: isProduction ? 'missing' : 'dev-fallback' };
    try {
        await redis.ping();
        return { ok: true, mode: 'redis' };
    } catch (_) {
        return { ok: false, mode: 'redis' };
    }
};

const getRateLimitStore = (prefix) => {
    const redis = getRedis();
    if (!redis || !RedisStore) return undefined;
    return new RedisStore({
        sendCommand: (...args) => redis.call(...args),
        prefix: `rl:${prefix}:`,
    });
};

const cacheGet = async (key) => {
    const redis = getRedis();
    if (!redis) return null;
    try {
        const value = await redis.get(`cache:${key}`);
        return value ? JSON.parse(value) : null;
    } catch (_) {
        return null;
    }
};

const cacheSet = async (key, value, ttlSeconds = 60) => {
    const redis = getRedis();
    if (!redis) return false;
    try {
        await redis.set(`cache:${key}`, JSON.stringify(value), 'EX', ttlSeconds);
        return true;
    } catch (_) {
        return false;
    }
};

const invalidateCache = async (...patterns) => {
    const redis = getRedis();
    if (!redis) return 0;
    let deleted = 0;
    for (const pattern of patterns) {
        let cursor = '0';
        do {
            const [next, keys] = await redis.scan(cursor, 'MATCH', `cache:${pattern}`, 'COUNT', 100);
            cursor = next;
            if (keys.length) deleted += await redis.del(...keys);
        } while (cursor !== '0');
    }
    return deleted;
};

module.exports = { getRedis, pingRedis, getRateLimitStore, cacheGet, cacheSet, invalidateCache };
