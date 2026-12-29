const test = require('node:test');
const assert = require('node:assert/strict');
const Product = require('./productModel');
const {
    getDocumentModelForTable,
    normalizeCollectionTableName,
} = require('./mysqlDocumentModel');

test('resolves registered document models by their MySQL collection name', () => {
    assert.equal(getDocumentModelForTable('mysql_products'), Product);
    assert.equal(normalizeCollectionTableName('products'), 'mysql_products');
    assert.equal(normalizeCollectionTableName('mysql_products'), 'mysql_products');
});

test('rejects collection names that could alter a table identifier', () => {
    assert.throws(() => normalizeCollectionTableName('products;DROP TABLE users'));
    assert.throws(() => normalizeCollectionTableName('mysql_'));
});
