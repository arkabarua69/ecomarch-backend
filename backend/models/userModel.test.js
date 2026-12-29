const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

let storedUser = { _id: 'test-user', password: undefined };
let compareCalls = 0;
const userModelPath = path.join(__dirname, 'userModel.js');
const fakeModel = {
    async create(data) { return data; },
    find() { return makeQuery(); },
    findOne() { return makeQuery(); },
    findById() { return makeQuery(); },
};
const bcrypt = {
    async hash(value) { return value; },
    async compare() {
        compareCalls += 1;
        throw new Error('invalid bcrypt hash');
    },
};

function makeQuery() {
    return {
        select() { return this; },
        async execute() { return { ...storedUser }; },
        then(resolve, reject) { return this.execute().then(resolve, reject); },
    };
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (parent?.filename === userModelPath && request === './mysqlDocumentModel') {
        return { createDocumentModel: () => fakeModel, getValue: () => undefined };
    }
    if (parent?.filename === userModelPath && request === 'bcryptjs') return bcrypt;
    if (parent?.filename === userModelPath && request === 'jsonwebtoken') return { sign: () => 'test-token' };
    return originalLoad.call(this, request, parent, isMain);
};
const User = require('./userModel');
Module._load = originalLoad;

test('comparePassword fails closed for missing or malformed hashes', async () => {
    const userWithoutHash = await User.findOne({});
    assert.equal(await userWithoutHash.comparePassword('candidate-password'), false);
    assert.equal(compareCalls, 0);

    storedUser = { _id: 'test-user', password: 'not-a-valid-hash' };
    const userWithMalformedHash = await User.findOne({});
    assert.equal(await userWithMalformedHash.comparePassword('candidate-password'), false);
    assert.equal(compareCalls, 1);
});