const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const { getUnlockCode } = require('../../utils/chest');
const {
  formatDateYMD,
  formatReadableTime,
  describeScheduleHint,
} = require('../../utils/time');

Page({
  data: {
    coins: 0,
    reminders: [],
    filteredReminders: [],
    chestReadyCount: 0,
    pendingCount: 0,
    pushedCount: 0,
    openedCount: 0,
    activeFilter: 'all',

    formDate: formatDateYMD(),
    formTime: '08:00',
    formTitle: '',
    formNote: '',
    submitting: false,

    cloudConfigured: false,
    syncing: false,
    syncHint: '云端已连接，下拉可拉取最新宝箱状态',

    chestModal: {
      visible: false,
      opening: false,
      reward: 0,
      title: '',
      tier: { label: '', emoji: '🪙' },
    },

    codeModal: {
      visible: false,
      reminderId: '',
      expectedCode: '',
      input: '',
    },
  },

  onLoad() {
    const cfg = storage.getConfig();
    this.setData({
      formDate: formatDateYMD(),
      formTime: cfg.defaultTime || '08:00',
    });
  },

  onShow() {
    const cfg = storage.getConfig();
    this.setData({
      cloudConfigured: storage.isCloudConfigured(cfg),
      formTime: this.data.formTitle ? this.data.formTime : (cfg.defaultTime || '08:00'),
    });
    this.renderFromLocal();
    if (storage.isCloudConfigured(cfg)) {
      this.pullCloudState(true);
    }
  },

  onPullDownRefresh() {
    this.pullCloudState(false).finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  renderFromLocal() {
    const state = storage.getState();
    const enriched = (state.reminders || []).map((item) => ({
      ...item,
      scheduleHint: describeScheduleHint(item.date, item.time),
      pushedAtLabel: formatReadableTime(item.pushedAt),
      chestOpenedAtLabel: formatReadableTime(item.chestOpenedAt),
    }));

    const chestReadyCount = enriched.filter((r) => r.status === 'chest_ready').length;
    const pendingCount = enriched.filter((r) => r.status === 'pending').length;
    const pushedCount = enriched.filter((r) => r.status === 'pushed').length;
    const openedCount = enriched.filter((r) => r.status === 'opened').length;

    const filtered = this.applyFilter(enriched, this.data.activeFilter);

    this.setData({
      coins: state.coins || 0,
      reminders: enriched,
      filteredReminders: filtered,
      chestReadyCount,
      pendingCount,
      pushedCount,
      openedCount,
    });
  },

  applyFilter(list, filter) {
    if (filter === 'chest_ready') return list.filter((r) => r.status === 'chest_ready');
    if (filter === 'active') return list.filter((r) => r.status === 'pending' || r.status === 'pushed');
    if (filter === 'opened') return list.filter((r) => r.status === 'opened');
    return list;
  },

  onFilterTap(e) {
    const filter = e.currentTarget.dataset.filter || 'all';
    this.setData({
      activeFilter: filter,
      filteredReminders: this.applyFilter(this.data.reminders, filter),
    });
  },

  onDateChange(e) {
    this.setData({ formDate: e.detail.value });
  },

  onTimeChange(e) {
    this.setData({ formTime: e.detail.value });
  },

  onTitleInput(e) {
    this.setData({ formTitle: e.detail.value });
  },

  onNoteInput(e) {
    this.setData({ formNote: e.detail.value });
  },

  goSettings() {
    wx.switchTab({ url: '/pages/settings/settings' });
  },

  goCards() {
    wx.switchTab({ url: '/pages/cards/cards' });
  },

  async onRefreshTap() {
    if (!this.data.cloudConfigured) {
      wx.showToast({ title: '请先在设置中配置云端', icon: 'none' });
      return;
    }
    await this.pullCloudState(false);
  },

  async pullCloudState(silent) {
    if (this.data.syncing) return;
    this.setData({ syncing: true });
    try {
      const prevChestCount = this.data.chestReadyCount;
      const result = await sync.pullAndMerge();
      this.renderFromLocal();
      const nowTime = formatReadableTime(result.state.updatedAt);
      this.setData({
        syncHint: `云端已同步 · ${nowTime.slice(11) || '刚刚'}`,
      });
      if (!silent) {
        if (this.data.chestReadyCount > prevChestCount) {
          wx.showToast({ title: '🎁 发现新宝箱！', icon: 'none' });
        } else {
          wx.showToast({ title: '已同步最新状态', icon: 'success' });
        }
      }
    } catch (err) {
      this.setData({ syncHint: `同步失败：${err.message}` });
      if (!silent) {
        wx.showToast({ title: err.message || '同步失败', icon: 'none' });
      }
    } finally {
      this.setData({ syncing: false });
    }
  },

  async onAddReminder() {
    const title = String(this.data.formTitle || '').trim();
    const note = String(this.data.formNote || '').trim();
    const date = this.data.formDate;
    const time = this.data.formTime || '08:00';

    if (!title) {
      wx.showToast({ title: '请先写下要提醒的事情', icon: 'none' });
      return;
    }
    if (!date) {
      wx.showToast({ title: '请选择提醒日期', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    storage.addReminder({ title, note, date, time });
    this.setData({ formTitle: '', formNote: '' });
    this.renderFromLocal();

    try {
      const res = await sync.syncStateToCloud(`feat: add reminder ${date} ${time} [skip ci]`);
      this.renderFromLocal();
      if (res.skipped) {
        wx.showToast({ title: '已本地保存（未配置云端）', icon: 'none' });
      } else {
        wx.showToast({ title: '已保存并同步云端', icon: 'success' });
        this.setData({ syncHint: '已同步到云端，到点自动推送' });
      }
    } catch (err) {
      wx.showToast({ title: `本地已存，云端失败：${err.message}`, icon: 'none' });
    } finally {
      this.setData({ submitting: false });
    }
  },

  onDeleteTap(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除待办',
      content: '确认删除这条待办记录吗？（已获得的累计金币不会减少）',
      success: async (res) => {
        if (!res.confirm) return;
        storage.deleteReminder(id);
        this.renderFromLocal();
        try {
          await sync.syncStateToCloud('chore: delete reminder [skip ci]');
        } catch (err) {
          wx.showToast({ title: `本地已删，云端失败：${err.message}`, icon: 'none' });
        }
      },
    });
  },

  onManualUnlockTap(e) {
    const id = e.currentTarget.dataset.id;
    const target = this.data.reminders.find((item) => item.id === id);
    if (!target) return;

    const cfg = storage.getConfig();
    if (cfg.requireUnlockCode) {
      this.setData({
        codeModal: {
          visible: true,
          reminderId: id,
          expectedCode: getUnlockCode(target),
          input: '',
        },
      });
      return;
    }

    this.unlockReminderToChest(id);
  },

  onCodeInput(e) {
    this.setData({
      'codeModal.input': String(e.detail.value || '').toUpperCase(),
    });
  },

  onCloseCodeModal() {
    this.setData({ 'codeModal.visible': false });
  },

  onConfirmCodeUnlock() {
    const { reminderId, expectedCode, input } = this.data.codeModal;
    if (String(input || '').trim().toUpperCase() !== expectedCode) {
      wx.showToast({ title: '口令不匹配，请查看微信推送', icon: 'none' });
      return;
    }
    this.setData({ 'codeModal.visible': false });
    this.unlockReminderToChest(reminderId);
  },

  async unlockReminderToChest(reminderId) {
    storage.markReminderStatus(reminderId, 'chest_ready');
    this.renderFromLocal();
    wx.showToast({ title: '🎁 已变成宝箱，点击开启！', icon: 'none' });
    try {
      await sync.syncStateToCloud('chore: unlock reminder chest [skip ci]');
    } catch (_) {
      // Keep local chest_ready state; next sync will merge upward.
    }
  },

  onOpenChestTap(e) {
    const id = e.currentTarget.dataset.id;
    const target = this.data.reminders.find((item) => item.id === id);
    if (!target || target.status !== 'chest_ready') return;

    if (wx.vibrateShort) {
      wx.vibrateShort({ type: 'medium' });
    }

    this.setData({
      chestModal: {
        visible: true,
        opening: true,
        reward: 0,
        title: target.title,
        tier: { label: '', emoji: '🎁' },
      },
    });

    setTimeout(async () => {
      const result = storage.openReminderChest(id);
      if (!result.ok) {
        this.setData({ 'chestModal.visible': false });
        wx.showToast({ title: result.reason || '开启失败', icon: 'none' });
        return;
      }

      this.renderFromLocal();
      this.setData({
        chestModal: {
          visible: true,
          opening: false,
          reward: result.reward,
          title: target.title,
          tier: result.tier,
        },
      });

      try {
        await sync.syncStateToCloud(`chore: open chest +${result.reward} coins [skip ci]`);
      } catch (err) {
        this.setData({ syncHint: `金币已本地累计，待同步：${err.message}` });
      }
    }, 520);
  },

  onCloseChestModal() {
    if (this.data.chestModal.opening) return;
    this.setData({ 'chestModal.visible': false });
  },

  noop() {},
});
