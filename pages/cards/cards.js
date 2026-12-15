const storage = require('../../utils/storage');
const sync = require('../../utils/github-sync');
const {
  PACK_COST,
  SOURCE_TOTAL_COUNT,
  RARITY_META,
  buildCatalogMap,
  enrichCard,
} = require('../../utils/cards');

Page({
  data: {
    coins: 0,
    packCost: PACK_COST,
    sourceTotalCount: SOURCE_TOTAL_COUNT,
    catalogSize: 120,
    totalPacksOpened: 0,
    ownedUniqueCount: 0,
    totalOwnedCopies: 0,
    rarityFilter: 'ALL',
    rarityCounts: { UR: 0, SR: 0, R: 0, N: 0 },
    allAlbumCards: [],
    albumCards: [],
    buying: false,

    packModal: {
      visible: false,
      cards: [],
      revealedCount: 0,
    },

    previewModal: {
      visible: false,
      card: null,
    },
  },

  onShow() {
    this.renderFromLocal();
    const cfg = storage.getConfig();
    if (storage.isCloudConfigured(cfg)) {
      sync
        .pullAndMerge()
        .then(() => this.renderFromLocal())
        .catch(() => {});
    }
  },

  onPullDownRefresh() {
    sync
      .pullAndMerge()
      .catch(() => {})
      .finally(() => {
        this.renderFromLocal();
        wx.stopPullDownRefresh();
      });
  },

  renderFromLocal() {
    const state = storage.getState();
    const cfg = storage.getConfig();
    const catalog = storage.getActiveCardCatalog();
    const catalogMap = buildCatalogMap(catalog);
    const collection = state.cardCollection || {};

    const rarityCounts = { UR: 0, SR: 0, R: 0, N: 0 };
    let totalOwnedCopies = 0;

    const allAlbumCards = Object.values(collection)
      .filter((entry) => entry && Number(entry.count) > 0)
      .map((entry) => {
        const rarity = RARITY_META[entry.rarity] ? entry.rarity : 'N';
        rarityCounts[rarity] += 1;
        totalOwnedCopies += Number(entry.count) || 0;
        return enrichCard({ ...entry, rarity }, catalogMap, cfg.cardImageBaseUrl);
      })
      .sort((a, b) => {
        const oa = (RARITY_META[a.rarity] || RARITY_META.N).order;
        const ob = (RARITY_META[b.rarity] || RARITY_META.N).order;
        if (oa !== ob) return oa - ob;
        return Number(a.id) - Number(b.id);
      });

    const filtered = this.filterAlbum(allAlbumCards, this.data.rarityFilter);

    this.setData({
      coins: state.coins || 0,
      catalogSize: catalog.length,
      totalPacksOpened: state.totalPacksOpened || 0,
      ownedUniqueCount: allAlbumCards.length,
      totalOwnedCopies,
      rarityCounts,
      allAlbumCards,
      albumCards: filtered,
    });
  },

  filterAlbum(list, rarity) {
    if (rarity === 'ALL') return list;
    return list.filter((item) => item.rarity === rarity);
  },

  onFilterTap(e) {
    const rarity = e.currentTarget.dataset.rarity || 'ALL';
    this.setData({
      rarityFilter: rarity,
      albumCards: this.filterAlbum(this.data.allAlbumCards, rarity),
    });
  },

  async onBuyPackTap() {
    if (this.data.buying) return;
    if (this.data.coins < PACK_COST) {
      wx.showToast({
        title: `还差 ${PACK_COST - this.data.coins} 金币，去开宝箱赚金币吧`,
        icon: 'none',
      });
      return;
    }

    this.setData({ buying: true });
    const result = storage.buyCardPack();
    if (!result.ok) {
      this.setData({ buying: false });
      wx.showToast({ title: result.reason || '购包失败', icon: 'none' });
      return;
    }

    if (wx.vibrateShort) {
      wx.vibrateShort({ type: 'medium' });
    }

    const revealCards = result.pack.cards.map((card, idx) => ({
      ...card,
      slot: idx,
      revealed: false,
    }));

    this.renderFromLocal();
    this.setData({
      buying: false,
      packModal: {
        visible: true,
        cards: revealCards,
        revealedCount: 0,
      },
    });

    try {
      await sync.syncStateToCloud(`chore: buy 10-card pack (-${PACK_COST} coins) [skip ci]`);
    } catch (_) {
      // Saved locally; next sync merges packHistory cleanly
    }
  },

  onBuyAnotherPackTap() {
    this.onBuyPackTap();
  },

  onRevealCardTap(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const cards = this.data.packModal.cards;
    if (!cards[idx]) return;

    if (cards[idx].revealed) {
      this.openPreviewById(cards[idx].id, cards[idx]);
      return;
    }

    if (wx.vibrateShort) {
      wx.vibrateShort({ type: cards[idx].rarity === 'UR' ? 'heavy' : 'light' });
    }

    const nextCards = cards.map((c, i) => (i === idx ? { ...c, revealed: true } : c));
    const revealedCount = nextCards.filter((c) => c.revealed).length;
    this.setData({
      'packModal.cards': nextCards,
      'packModal.revealedCount': revealedCount,
    });
  },

  onRevealAllTap() {
    const nextCards = this.data.packModal.cards.map((c) => ({ ...c, revealed: true }));
    if (wx.vibrateShort) {
      wx.vibrateShort({ type: 'medium' });
    }
    this.setData({
      'packModal.cards': nextCards,
      'packModal.revealedCount': nextCards.length,
    });
  },

  onClosePackModal() {
    this.setData({ 'packModal.visible': false });
  },

  onPreviewCardTap(e) {
    const id = String(e.currentTarget.dataset.id || '');
    this.openPreviewById(id);
  },

  openPreviewById(id, fallbackCard) {
    const found = this.data.allAlbumCards.find((c) => String(c.id) === String(id));
    const card = found || (fallbackCard ? { ...fallbackCard, count: 1 } : null);
    if (!card) return;
    this.setData({
      previewModal: {
        visible: true,
        card,
      },
    });
  },

  onClosePreviewModal() {
    this.setData({ 'previewModal.visible': false });
  },

  noop() {},
});
