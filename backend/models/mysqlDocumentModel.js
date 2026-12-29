const crypto = require('crypto');
const { getPool, quoteId } = require('../config/mysql');

const modelRegistry = new Map();

const getValue = (obj, path) =>
    String(path).split('.').reduce((value, key) => value == null ? undefined : value[key], obj);

const setValue = (obj, path, value) => {
    const keys = String(path).split('.');
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        if (!current[keys[i]] || typeof current[keys[i]] !== 'object') current[keys[i]] = {};
        current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
};

const matches = (doc, filter = {}) => {
    for (const [path, condition] of Object.entries(filter || {})) {
        if (path === '$and') {
            if (!Array.isArray(condition) || !condition.every((item) => matches(doc, item))) return false;
            continue;
        }
        if (path === '$or') {
            if (!Array.isArray(condition) || !condition.some((item) => matches(doc, item))) return false;
            continue;
        }
        const value = getValue(doc, path);
        if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
            if (Object.prototype.hasOwnProperty.call(condition, '$in')) {
                if (!condition.$in.map(String).includes(String(value))) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$nin')) {
                if (condition.$nin.map(String).includes(String(value))) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$ne')) {
                if (String(value) === String(condition.$ne)) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$gte')) {
                if (!(value >= condition.$gte)) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$lte')) {
                if (!(value <= condition.$lte)) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$gt')) {
                if (!(value > condition.$gt)) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$lt')) {
                if (!(value < condition.$lt)) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$regex')) {
                const regex = condition.$regex instanceof RegExp ? condition.$regex : new RegExp(condition.$regex, condition.$options || 'i');
                if (!regex.test(String(value ?? ''))) return false;
            } else if (Object.prototype.hasOwnProperty.call(condition, '$exists')) {
                if ((value !== undefined) !== Boolean(condition.$exists)) return false;
            } else if (String(value) !== String(condition)) {
                return false;
            }
        } else if (String(value) !== String(condition)) {
            return false;
        }
    }
    return true;
};

const applyUpdate = (doc, update) => {
    const source = update.$set ? update.$set : update;
    for (const [path, value] of Object.entries(source)) {
        setValue(doc, path, value);
    }
    if (update.$unset) {
        for (const path of Object.keys(update.$unset)) setValue(doc, path, undefined);
    }
    if (update.$inc) {
        for (const [path, amount] of Object.entries(update.$inc)) {
            setValue(doc, path, (Number(getValue(doc, path)) || 0) + amount);
        }
    }
    if (update.$push) {
        for (const [path, value] of Object.entries(update.$push)) {
            const current = getValue(doc, path);
            setValue(doc, path, [...(Array.isArray(current) ? current : []), value]);
        }
    }
    if (update.$pull) {
        for (const [path, condition] of Object.entries(update.$pull)) {
            const current = getValue(doc, path);
            if (Array.isArray(current)) {
                setValue(doc, path, current.filter((item) => {
                    if (typeof condition === 'object') return !matches(item, condition);
                    return String(item) !== String(condition);
                }));
            }
        }
    }
    return doc;
};

const normalizeId = (value) => String(value && value._id ? value._id : value);

const normalizeCollectionTableName = (value) => {
    const raw = String(value || '').trim().toLowerCase();
    const table = raw.startsWith('mysql_') ? raw : `mysql_${raw}`;
    if (!/^mysql_[a-z_][a-z0-9_]*$/.test(table)) {
        throw new TypeError('Invalid collection name');
    }
    return table;
};

const getRegisteredDocumentModels = () =>
    [...new Set(modelRegistry.values())].filter((model) => model && model.collectionName);

const getDocumentModelForTable = (value) => {
    const table = normalizeCollectionTableName(value);
    const registered = getRegisteredDocumentModels().find((model) => model.collectionName === table);
    if (registered) return registered;
    return createDocumentModel(table.slice('mysql_'.length));
};

class Document {
    constructor(model, data) {
        Object.assign(this, data);
        this._model = model;
        if (data && data._id) this.id = String(data._id);
    }
    get(path) { return getValue(this, path); }
    set(path, value) {
        if (typeof path === 'object') {
            for (const [key, item] of Object.entries(path)) setValue(this, key, item);
        } else setValue(this, path, value);
        return this;
    }
    async save() { return this._model._saveDocument(this); }
    toObject() {
        const result = { ...this };
        delete result._model;
        delete result.password;
        delete result.resetPasswordToken;
        delete result.resetPasswordExpire;
        delete result.__v;
        return result;
    }
    toJSON() {
        const result = { ...this };
        delete result._model;
        delete result.password;
        delete result.resetPasswordToken;
        delete result.resetPasswordExpire;
        delete result.__v;
        return result;
    }
}

class Query {
    constructor(model, operation, filter, options = {}) {
        this.model = model;
        this.operation = operation;
        this.filter = filter;
        this.options = { ...options };
    }
    sort(value) {
        if (typeof value === 'string') {
            this.options.sort = value.split(/\s+/).filter(Boolean).reduce((result, item) => {
                result[item.startsWith('-') ? item.slice(1) : item] = item.startsWith('-') ? -1 : 1;
                return result;
            }, {});
        } else this.options.sort = value;
        return this;
    }
    limit(value) { this.options.limit = value; return this; }
    skip(value) { this.options.skip = value; return this; }
    find(filter) {
        if (!filter || Object.keys(filter).length === 0) return this;
        if (!this.filter || Object.keys(this.filter).length === 0) {
            this.filter = filter;
        } else {
            this.filter = { $and: [this.filter, filter] };
        }
        return this;
    }
    select(value) { this.options.select = value; return this; }
    populate(path, fields) { this.options.populate = this.options.populate || []; this.options.populate.push({ path, fields }); return this; }
    lean(value = true) { this.options.lean = value; return this; }
    clone() {
        const copy = new Query(this.model, this.operation, this.filter ? JSON.parse(JSON.stringify(this.filter)) : {}, JSON.parse(JSON.stringify(this.options)));
        return copy;
    }
    then(resolve, reject) { return this.execute().then(resolve, reject); }
    async execute() { return this.model._executeQuery(this); }
}

const createDocumentModel = (collectionName) => {
    const table = `mysql_${collectionName.toLowerCase().replace(/[^a-zA-Z0-9]/g, '_')}`;
    modelRegistry.set(collectionName.toLowerCase(), null);
    modelRegistry.set(collectionName, null);

    class Model {
        constructor(data = {}) {
            return new Document(Model, data);
        }
        static async ensureTable() {
            const pool = getPool();
            await pool.query(
                `CREATE TABLE IF NOT EXISTS ${quoteId(table)} (
                    id VARCHAR(36) NOT NULL PRIMARY KEY,
                    data JSON NOT NULL,
                    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
                    INDEX idx_created_at (created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
            );
        }

        static async _rows() {
            await Model.ensureTable();
            const [rows] = await getPool().query(`SELECT id, data FROM ${quoteId(table)} ORDER BY created_at`);
            return rows.map((row) => {
                const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
                data._id = data._id || row.id;
                return data;
            });
        }

        static _hydrate(data, lean) {
            if (lean) return data;
            return new Document(Model, data);
        }

        static async _executeQuery(query) {
            let rows = await Model._rows();
            if (query.filter) {
                if (typeof query.filter === 'string') query.filter = { _id: normalizeId(query.filter) };
                rows = rows.filter((row) => matches(row, query.filter));
            }

            if (query.options.sort) {
                const entries = Object.entries(query.options.sort);
                rows.sort((a, b) => {
                    for (const [path, direction] of entries) {
                        const av = getValue(a, path); const bv = getValue(b, path);
                        if (String(av) < String(bv)) return -1 * direction;
                        if (String(av) > String(bv)) return direction;
                    }
                    return 0;
                });
            }
            if (query.options.skip) rows = rows.slice(query.options.skip);
            if (query.options.limit) rows = rows.slice(0, query.options.limit);

            if (query.options.populate) {
                for (const row of rows) {
                    for (const population of query.options.populate) {
                        const id = getValue(row, population.path);
                        if (!id) continue;
                        const singular = population.path.replace(/s$/, '');
                        const candidates = [
                            population.path.toLowerCase() + 's',
                            population.path.toLowerCase(),
                            singular.toLowerCase() + 's',
                            singular.toLowerCase(),
                        ];
                        let relatedModel = null;
                        for (const candidate of candidates) {
                            relatedModel = modelRegistry.get(candidate);
                            if (relatedModel) break;
                        }
                        if (!relatedModel) continue;
                        const related = await relatedModel.findById(normalizeId(id)).lean();
                        if (related && population.fields) {
                            const fields = population.fields.split(/\s+/).filter(Boolean).filter((field) => !field.startsWith('-'));
                            const projected = {};
                            for (const field of fields) if (field !== '_id') projected[field] = getValue(related, field);
                            setValue(row, population.path, { _id: related._id, ...projected });
                        } else if (related) {
                            setValue(row, population.path, related);
                        }
                    }
                }
            }

            if (query.operation === 'count') return rows.length;
            if (query.operation === 'findOne') return rows.length ? Model._hydrate(rows[0], query.options.lean) : null;

            return rows.map((row) => Model._hydrate(row, query.options.lean));
        }

        static find(filter = {}) { return new Query(Model, 'find', filter); }
        static findOne(filter = {}) { return new Query(Model, 'findOne', filter); }
        static findById(id) { return new Query(Model, 'findOne', { _id: normalizeId(id) }); }
        static async countDocuments(filter = {}) { return new Query(Model, 'count', filter).execute(); }

        static async create(data) {
            if (Array.isArray(data)) return Model.insertMany(data);
            await Model.ensureTable();
            const doc = typeof data.toJSON === 'function' ? data.toJSON() : { ...data };
            doc._id = doc._id ? normalizeId(doc._id) : crypto.randomUUID();
            doc.createdAt = doc.createdAt || new Date().toISOString();
            doc.updatedAt = new Date().toISOString();
            await getPool().execute(
                `INSERT INTO ${quoteId(table)} (id, data) VALUES (?, ?)`,
                [doc._id, JSON.stringify(doc)]
            );
            return Model._hydrate(doc, false);
        }

        static async insertMany(documents) {
            const created = [];
            for (const document of documents) created.push(await Model.create(document));
            return created;
        }

        static async _saveDocument(document) {
            await Model.ensureTable();
            const data = document.toJSON();
            data.updatedAt = new Date().toISOString();
            await getPool().execute(
                `INSERT INTO ${quoteId(table)} (id, data) VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = CURRENT_TIMESTAMP(6)`,
                [normalizeId(data._id), JSON.stringify(data)]
            );
            return document;
        }

        static async updateOne(filter, update) {
            const document = await Model.findOne(filter).lean();
            if (!document) return { matchedCount: 0, modifiedCount: 0 };
            applyUpdate(document, update);
            await Model._saveRaw(document);
            return { matchedCount: 1, modifiedCount: 1 };
        }
        static async updateMany(filter, update) {
            const documents = await Model.find(filter).lean();
            for (const document of documents) {
                applyUpdate(document, update);
                await Model._saveRaw(document);
            }
            return { matchedCount: documents.length, modifiedCount: documents.length };
        }
        static async _saveRaw(document) {
            await Model.ensureTable();
            const data = { ...document };
            await getPool().execute(
                `UPDATE ${quoteId(table)} SET data = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
                [JSON.stringify(data), normalizeId(data._id)]
            );
        }
        static async deleteOne(filter) {
            const document = await Model.findOne(filter).lean();
            if (!document) return { deletedCount: 0 };
            await getPool().execute(`DELETE FROM ${quoteId(table)} WHERE id = ?`, [normalizeId(document._id)]);
            return { deletedCount: 1 };
        }
        static async deleteMany(filter) {
            const documents = await Model.find(filter).lean();
            for (const document of documents) {
                await getPool().execute(`DELETE FROM ${quoteId(table)} WHERE id = ?`, [normalizeId(document._id)]);
            }
            return { deletedCount: documents.length };
        }
        static async findByIdAndUpdate(id, update, options = {}) {
            const document = await Model.findById(id).lean();
            if (!document) return null;
            applyUpdate(document, update);
            await Model._saveRaw(document);
            return options.new ? Model.findById(id).lean() : document;
        }
        static async findOneAndUpdate(filter, update, options = {}) {
            const document = await Model.findOne(filter).lean();
            if (!document) return null;
            applyUpdate(document, update);
            await Model._saveRaw(document);
            return options.new ? Model.findOne(filter).lean() : document;
        }
        static async findByIdAndDelete(id) {
            const document = await Model.findById(id).lean();
            if (document) await getPool().execute(`DELETE FROM ${quoteId(table)} WHERE id = ?`, [normalizeId(document._id)]);
            return document;
        }
        static async findOneAndDelete(filter) { return Model.findByIdAndDelete((await Model.findOne(filter).lean())?._id); }
        static async aggregate(pipeline = []) {
            let rows = await Model._rows();
            for (const stage of pipeline) {
                if (stage.$match) rows = rows.filter((row) => matches(row, stage.$match));
                if (stage.$sort) {
                    rows.sort((a, b) => {
                        for (const [path, direction] of Object.entries(stage.$sort)) {
                            const av = getValue(a, path); const bv = getValue(b, path);
                            if (String(av) < String(bv)) return -1 * direction;
                            if (String(av) > String(bv)) return direction;
                        }
                        return 0;
                    });
                }
                if (stage.$group) {
                    const groups = new Map();
                    for (const row of rows) {
                        const keyPath = stage.$group._id;
                        const key = typeof keyPath === 'string' && keyPath.startsWith('$') ? getValue(row, keyPath.slice(1)) : keyPath;
                        if (!groups.has(String(key))) groups.set(String(key), { _id: key });
                        const group = groups.get(String(key));
                        for (const [field, expression] of Object.entries(stage.$group)) {
                            if (field === '_id') continue;
                            if (expression.$sum) {
                                const increment = typeof expression.$sum === 'number' ? expression.$sum : Number(getValue(row, String(expression.$sum).slice(1)) || 0);
                                group[field] = (group[field] || 0) + increment;
                            }
                        }
                    }
                    rows = [...groups.values()];
                }
            }
            return rows;
        }
    }
    Model.collectionName = table;
    modelRegistry.set(collectionName.toLowerCase(), Model);
    modelRegistry.set(collectionName, Model);
    return Model;
};

module.exports = {
    createDocumentModel,
    getDocumentModelForTable,
    getRegisteredDocumentModels,
    normalizeCollectionTableName,
    getValue,
    setValue,
    matches,
    applyUpdate,
};
