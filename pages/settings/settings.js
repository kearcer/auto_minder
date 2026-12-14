const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const { formatDateYMD } = require('../../utils/time');

Page({
  data: {
    config: { ...storage.DEFAULT_CONFIG },
    testing: false,
    syncing: false,
  },

  onShow() {
    this.setData({
      config: storage.getConfig(),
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
});
