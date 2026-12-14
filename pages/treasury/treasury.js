const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const { getRewardTier } = require('../../utils/chest');
const { formatReadableTime } = require('../../utils/time');

Page({
  data: {
    coins: 0,
    totalChestsOpened: 0,
    avgCoins: 0,
    bestCoins: 0,
    history: [],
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

  render() {
    const state = storage.getState();
    const rawHistory = state.coinHistory || [];
    const history = rawHistory.map((item) => ({
      ...item,
      openedAtLabel: formatReadableTime(item.openedAt),
      tier: getRewardTier(Number(item.coins) || 0),
    }));

    const totalChestsOpened = history.length;
    const coins = state.coins || 0;
    const avgCoins = totalChestsOpened > 0 ? Math.round(coins / totalChestsOpened) : 0;
    const bestCoins = history.reduce((m, item) => Math.max(m, Number(item.coins) || 0), 0);

    this.setData({
      coins,
      totalChestsOpened,
      avgCoins,
      bestCoins,
      history,
    });
  },
});
