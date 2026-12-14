const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const { getRewardTier } = require('../../utils/chest');
const { formatReadableTime } = require('../../utils/time');

Page({
  data: {
    coins: 0,
    totalEarnedCoins: 0,
    totalSpentCoins: 0,
    totalChestsOpened: 0,
    totalPacksOpened: 0,
    ledger: [],
  },

  onShow() {
    this.render();
  },

  onPullDownRefresh() {
    sync
      .pullAndMerge()
      .catch(() => {})
      .finally(() => {
        this.render();
        wx.stopPullDownRefresh();
      });
  },

  goCards() {
    wx.switchTab({ url: '/pages/cards/cards' });
  },

  render() {
    const state = storage.getState();
    const earnEntries = (state.coinHistory || []).map((item) => {
      const amount = Number(item.coins) || 0;
      const tier = getRewardTier(amount);
      return {
        id: item.id,
        kind: 'earn',
        title: `宝箱：${item.title || '待办提醒'}`,
        subtitle: `${tier.emoji} ${tier.label}`,
        amount,
        rawTime: item.openedAt || '',
        timeLabel: formatReadableTime(item.openedAt),
      };
    });

    const spendEntries = (state.packHistory || []).map((pack) => {
      const cards = Array.isArray(pack.cards) ? pack.cards : [];
      const urCount = cards.filter((c) => c.rarity === 'UR').length;
      const srCount = cards.filter((c) => c.rarity === 'SR').length;
      return {
        id: pack.id,
        kind: 'spend',
        title: `购买游戏王卡包（${pack.cardCount || cards.length || 10} 张）`,
        subtitle: `抽中 UR ×${urCount} · SR ×${srCount}`,
        amount: Number(pack.cost) || 100,
        rawTime: pack.openedAt || '',
        timeLabel: formatReadableTime(pack.openedAt),
      };
    });

    const ledger = [...earnEntries, ...spendEntries].sort((a, b) =>
      String(b.rawTime).localeCompare(String(a.rawTime))
    );

    this.setData({
      coins: state.coins || 0,
      totalEarnedCoins: state.totalEarnedCoins || 0,
      totalSpentCoins: state.totalSpentCoins || 0,
      totalChestsOpened: state.totalChestsOpened || 0,
      totalPacksOpened: state.totalPacksOpened || 0,
      ledger,
    });
  },
});
