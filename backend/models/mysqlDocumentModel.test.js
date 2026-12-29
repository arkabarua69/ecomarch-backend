const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const rows = new Map();
const pool = {
    async query(sql) {
        if (sql.startsWith('SELECT id, data FROM')) {
            return [[...rows].map(([id, data]) => ({ id, data })), []];
        }
        return [[], []];
    },
    async execute(sql, params) {
        if (sql.startsWith('INSERT INTO')) {
            rows.set(params[0], JSON.parse(params[1]));
        }
        return [{ affectedRows: 1 }, []];
    },
};

const modelPath = path.join(__dirname, 'mysqlDocumentModel.js');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '../config/mysql' && parent?.filename === modelPath) {
        return { getPool: () => pool, quoteId: (value) => `\`${value}\`` };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const { createDocumentModel } = require('./mysqlDocumentModel');
Module._load = originalLoad;

test('findOneAndUpdate inserts when upsert is enabled', async () => {
    const Model = createDocumentModel('upsert_regression');
    const saved = await Model.findOneAndUpdate(
        { kind: 'site' },
        { title: 'Homepage', updatedAt: new Date('2026-01-01T00:00:00.000Z') },
        { upsert: true, new: true }
    );

    assert.equal(saved.kind, 'site');
    assert.equal(saved.title, 'Homepage');
    assert.equal(rows.size, 1);

    const missing = await Model.findOneAndUpdate({ kind: 'other' }, { title: 'No insert' });
    assert.equal(missing, null);
    assert.equal(rows.size, 1);
});