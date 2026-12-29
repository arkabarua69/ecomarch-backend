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
    createCollectionDoc,
    updateCollectionDoc,
    deleteCollectionDoc,
    createCollection,
    downloadBackup,
    refreshDatabaseCollections,
} = require('../controllers/databaseController');

const databaseAccess = [isAuthenticatedUser, authorizeRoles('admin', 'superadmin', 'manager')];
const superadminOnly = [isAuthenticatedUser, authorizeRoles('superadmin')];

router.get('/admin/database/status', ...databaseAccess, getDatabaseStatus);
router.get('/admin/database/refresh', ...databaseAccess, refreshDatabaseCollections);
router.post('/admin/database/test', ...databaseAccess, testConnection);
router.put('/admin/database/uri', ...superadminOnly, saveMongoUri);
router.post('/admin/database/drop', ...superadminOnly, dropCollections);
router.get('/admin/database/backup', ...superadminOnly, downloadBackup);

// Collection browser & editor
router.get('/admin/database/collections', ...databaseAccess, getCollections);
router.post('/admin/database/collections', ...databaseAccess, createCollection);
router.get('/admin/database/collections/:name', ...databaseAccess, getCollectionDocs);
router.post('/admin/database/collections/:name', ...databaseAccess, createCollectionDoc);
router.put('/admin/database/collections/:name/:id', ...databaseAccess, updateCollectionDoc);
router.delete('/admin/database/collections/:name/:id', ...databaseAccess, deleteCollectionDoc);

module.exports = router;
