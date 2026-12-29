const express = require('express');
const router = express.Router();
const { isAuthenticatedUser, authorizeRoles } = require('../middlewares/auth');
const {
    getDatabaseStatus,
    testConnection,
    saveMongoUri,
    dropCollections,
    getCollections,
    getCollectionDocs,
    updateCollectionDoc,
    deleteCollectionDoc,
    createCollection,
    downloadBackup,
} = require('../controllers/databaseController');

const readAccess = [isAuthenticatedUser, authorizeRoles('admin', 'manager')];
const superadminOnly = [isAuthenticatedUser, authorizeRoles('superadmin')];

router.get('/admin/database/status', ...readAccess, getDatabaseStatus);
router.post('/admin/database/test', ...readAccess, testConnection);
router.put('/admin/database/uri', ...superadminOnly, saveMongoUri);
router.post('/admin/database/drop', ...superadminOnly, dropCollections);
router.get('/admin/database/backup', ...superadminOnly, downloadBackup);

// Collection browser & editor
router.get('/admin/database/collections', ...readAccess, getCollections);
router.post('/admin/database/collections', ...superadminOnly, createCollection);
router.get('/admin/database/collections/:name', ...readAccess, getCollectionDocs);
router.put('/admin/database/collections/:name/:id', ...superadminOnly, updateCollectionDoc);
router.delete('/admin/database/collections/:name/:id', ...superadminOnly, deleteCollectionDoc);

module.exports = router;
