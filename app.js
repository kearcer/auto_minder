const storage = require('./utils/storage');

App({
  globalData: {
    lastSyncError: '',
    lastSyncAt: ''
  },

  onLaunch() {
    storage.ensureInitialized();
  }
});
