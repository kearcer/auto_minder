const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const { formatDateYMD } = require('../../utils/time');

Page({
  data: {
    config: { ...storage.DEFAULT_CONFIG },
    testing: false,
    syncing: false,
    loadingCards: false,
    activeCatalogCount: 120,
  },

  onShow() {
    this.setData({
      config: storage.getConfig(),
      activeCatalogCount: storage.getActiveCardCatalog().length,
    });
  },

  onModeChange(e) {
    const mode = e.currentTarget.dataset.mode;
    this.setData({ 'config.mode': mode });
  },

  onFieldInput(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ [`config.${key}`]: e.detail.value });
  },

  onDefaultTimeChange(e) {
    this.setData({ 'config.defaultTime': e.detail.value });
  },

  onRequireCodeChange(e) {
    this.setData({ 'config.requireUnlockCode': Boolean(e.detail.value) });
  },

  onSaveConfig() {
    const saved = storage.saveConfig(this.data.config);
    this.setData({ config: saved });
    wx.showToast({ title: '配置已保存', icon: 'success' });
  },

  async onTestConnection() {
    const saved = storage.saveConfig(this.data.config);
    this.setData({ config: saved, testing: true });
    try {
      const res = await sync.testConnection(saved);
      wx.showModal({
        title: '连接成功',
        content: `已读取云端状态：当前共有 ${res.reminderCount} 条待办，累计 ${res.coins} 金币。`,
        showCancel: false,
      });
    } catch (err) {
      wx.showModal({
        title: '连接失败',
        content: err.message || '请检查配置与网络（开发/体验版请确认已放行合法域名校验）',
        showCancel: false,
      });
    } finally {
      this.setData({ testing: false });
    }
  },

  async onSyncNow() {
    const saved = storage.saveConfig(this.data.config);
    this.setData({ config: saved, syncing: true });
    try {
      const res = await sync.syncStateToCloud('chore: manual two-way sync [skip ci]');
      if (res.skipped) {
        wx.showToast({ title: '请先填写完整云端配置', icon: 'none' });
      } else {
        wx.showToast({ title: '双向同步完成', icon: 'success' });
      }
    } catch (err) {
      wx.showToast({ title: err.message || '同步失败', icon: 'none' });
    } finally {
      this.setData({ syncing: false });
    }
  },

  onCreateDemoPushed() {
    const { reminder } = storage.addReminder({
      title: '演示待办：喝一杯温水并伸展一下',
      note: '本地演练数据（已模拟 PushPlus 推送到达）',
      date: formatDateYMD(),
      time: this.data.config.defaultTime || '08:00',
    });
    storage.markReminderStatus(reminder.id, 'pushed');
    wx.showToast({ title: '已生成，切回首页查看', icon: 'success' });
    setTimeout(() => {
      wx.switchTab({ url: '/pages/home/home' });
    }, 500);
  },

  onCreateDemoChest() {
    const { reminder } = storage.addReminder({
      title: '演示宝箱：收到微信推送并已点开',
      note: '点击这个宝箱即可随机开出 30~100 金币！',
      date: formatDateYMD(),
      time: this.data.config.defaultTime || '08:00',
    });
    storage.markReminderStatus(reminder.id, 'chest_ready');
    wx.showToast({ title: '🎁 宝箱已就绪，去开启！', icon: 'none' });
    setTimeout(() => {
      wx.switchTab({ url: '/pages/home/home' });
    }, 500);
  },

  onCreateThreeDemoChests() {
    const titles = [
      '演练宝箱 1：早起喝水打卡',
      '演练宝箱 2：午间活动肩颈',
      '演练宝箱 3：睡前整理待办',
    ];
    const today = formatDateYMD();
    const time = this.data.config.defaultTime || '08:00';
    for (const title of titles) {
      const { reminder } = storage.addReminder({
        title,
        note: '开完 3 个宝箱累计至少 90~300 金币，可去「抽卡卡册」抽 10 连包！',
        date: today,
        time,
      });
      storage.markReminderStatus(reminder.id, 'chest_ready');
    }
    wx.showToast({ title: '🎁 已生成 3 个宝箱！', icon: 'success' });
    setTimeout(() => {
      wx.switchTab({ url: '/pages/home/home' });
    }, 500);
  },

  onLoadRemoteCards() {
    const saved = storage.saveConfig(this.data.config);
    this.setData({ config: saved });
    if (!saved.cardImageBaseUrl) {
      wx.showToast({ title: '请先填入卡图基础 URL', icon: 'none' });
      return;
    }
    this.setData({ loadingCards: true });
    wx.request({
      url: `${saved.cardImageBaseUrl}/manifest.json`,
      method: 'GET',
      timeout: 15000,
      success: (res) => {
        const cards = res.data && Array.isArray(res.data.cards) ? res.data.cards : [];
        if (res.statusCode !== 200 || cards.length === 0) {
          wx.showToast({ title: 'manifest.json 读取失败', icon: 'none' });
          return;
        }
        storage.saveRemoteCardManifest(cards);
        this.setData({ activeCatalogCount: storage.getActiveCardCatalog().length });
        wx.showToast({ title: `已加载 ${cards.length} 张卡池`, icon: 'success' });
      },
      fail: () => {
        wx.showToast({ title: '网络请求失败，请检查地址', icon: 'none' });
      },
      complete: () => {
        this.setData({ loadingCards: false });
      },
    });
  },

  onResetCardPool() {
    const saved = storage.saveConfig({ cardImageBaseUrl: '' });
    storage.saveRemoteCardManifest([]);
    this.setData({
      config: saved,
      activeCatalogCount: storage.getActiveCardCatalog().length,
    });
    wx.showToast({ title: '已恢复内置 120 张卡池', icon: 'success' });
  },
});
