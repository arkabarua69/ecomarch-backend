const { createDocumentModel } = require('./mysqlDocumentModel');

class Schema {
    constructor(definition = {}, options = {}) {
        this.definition = definition;
        this.options = options;
        this.statics = {};
        this.methods = {};
        this.paths = {};
        const addPaths = (node, prefix = '') => {
            Object.entries(node || {}).forEach(([key, value]) => {
                const path = prefix ? `${prefix}.${key}` : key;
                if (value && typeof value === 'object' && !Array.isArray(value) && value.type !== undefined) {
                    this.paths[path] = value;
                } else if (value && typeof value === 'object' && !Array.isArray(value)) {
                    addPaths(value, path);
                } else {
                    this.paths[path] = value;
                }
            });
        };
        addPaths(definition);
    }
    set() {}
    pre() {}
    post() {}
}

Schema.ObjectId = String;
Schema.Types = { ObjectId: String, Mixed: Object };

const mongoose = {
    Schema,
    async connect() {
        const { connectDatabase } = require('../config/mysql');
        await connectDatabase();
        return mongoose;
    },
    async disconnect() {
        return;
    },
    connection: {
        db: {
            databaseName: process.env.DB_NAME || 'e-comarch',
        },
    },
    model(name, schema) {
        const Model = createDocumentModel(name);
        Model.schema = schema;
        for (const [key, value] of Object.entries(schema?.statics || {})) {
            Model[key] = value;
        }
        return Model;
    },
};

module.exports = mongoose;
