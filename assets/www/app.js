(function () {
  const APP_VERSION = '1.2.1';
  const MIN_COINS = 30;
  const MAX_COINS = 100;
  const PACK_COST = 100;
  const CARDS_PER_PACK = 10;
  const ALBUM_PAGE_SIZE = 90;
  const RARITY_ORDER = { UR: 0, SR: 1, R: 2, N: 3 };

  let catalog = [];
  let catalogMap = {};
  let cardExt = 'webp';
  let state = null;
  let config = null;

  let activeTab = 'home';
  let homeFilter = 'all';
  let albumFilter = 'ALL';
  let albumSearch = '';
  let albumLimit = ALBUM_PAGE_SIZE;
  let selectedBugCategory = '提醒通知';
  let latestReleaseInfo = null;
  let downloadingUpdate = false;
  let currentPackReveal = null;
  let chestOpeningLock = false;
  let toastTimer = null;

  // --- Bridge abstraction (works in Android WebView & desktop browser preview) ---
  const hasNative = typeof window.AndroidBridge !== 'undefined';

  function bridgeGetState() {
    try {
      const raw = hasNative ? window.AndroidBridge.getState() : localStorage.getItem('am_state');
      return normalizeState(raw ? JSON.parse(raw) : null);
    } catch (_) {
      return normalizeState(null);
    }
  }

  function bridgeSaveState(nextState) {
    const clean = normalizeState(nextState);
    const str = JSON.stringify(clean);
    if (hasNative) {
      window.AndroidBridge.saveState(str);
    } else {
      localStorage.setItem('am_state', str);
    }
    state = clean;
    return clean;
  }

  function bridgeGetConfig() {
    const def = {
      defaultTime: '08:00',
      lastTab: 'home',
      lastHomeFilter: 'all',
      lastAlbumFilter: 'ALL',
      updateOwner: 'kearcer',
      updateRepo: 'auto_minder',
    };
    try {
      const raw = hasNative ? window.AndroidBridge.getConfig() : localStorage.getItem('am_cfg');
      return { ...def, ...(raw ? JSON.parse(raw) : {}) };
    } catch (_) {
      return def;
    }
  }

  function bridgeSaveConfig(partialOrFull) {
    const merged = { ...(config || bridgeGetConfig()), ...(partialOrFull || {}) };
    const str = JSON.stringify(merged);
    if (hasNative) {
      window.AndroidBridge.saveConfig(str);
    } else {
      localStorage.setItem('am_cfg', str);
    }
    config = merged;
    return merged;
  }

  function vibrate(ms) {
    if (hasNative && window.AndroidBridge.vibrate) {
      window.AndroidBridge.vibrate(ms || 30);
    }
  }

  // --- Utilities ---
  function pad2(n) { return String(n).padStart(2, '0'); }

  function todayYMD() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function nowIso() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}+08:00`;
  }

  function formatReadable(iso) {
    if (!iso) return '';
    const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    return m ? `${m[1]} ${m[2]}` : String(iso).slice(0, 16).replace('T', ' ');
  }

  function parseLocalMillis(dateStr, timeStr) {
    const md = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!md) return 0;
    const mt = String(timeStr || '08:00').match(/^(\d{2}):(\d{2})/);
    const hh = mt ? Number(mt[1]) : 8;
    const mm = mt ? Number(mt[2]) : 0;
    return new Date(Number(md[1]), Number(md[2]) - 1, Number(md[3]), hh, mm, 0, 0).getTime();
  }

  function scheduleHint(dateStr, timeStr) {
    const target = parseLocalMillis(dateStr, timeStr);
    if (!target) return '';
    const diff = target - Date.now();
    if (diff <= 0) return '已到时间，即将弹出提醒';
    const mins = Math.ceil(diff / 60000);
    if (mins < 60) return `约 ${mins} 分钟后精准提醒`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `约 ${hours} 小时后提醒`;
    return `${Math.ceil(diff / 86400000)} 天后提醒`;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function randomId(prefix) {
    return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e7).toString(16)}`;
  }

  function rollChestCoins() {
    return MIN_COINS + Math.floor(Math.random() * (MAX_COINS - MIN_COINS + 1));
  }

  function getRewardTier(coins) {
    if (coins >= 95) return { label: '传说暴击！', emoji: '👑' };
    if (coins >= 81) return { label: '欧气满满！', emoji: '✨' };
    if (coins >= 55) return { label: '手气不错！', emoji: '🌟' };
    return { label: '小有收获！', emoji: '🪙' };
  }

  function rebuildCardCollection(packHistory) {
    const col = {};
    const sorted = [...(packHistory || [])].sort((a, b) =>
      String(a.openedAt || '').localeCompare(String(b.openedAt || ''))
    );
    for (const p of sorted) {
      for (const c of p.cards || []) {
        const id = String((c && c.id) || c || '');
        if (!id) continue;
        if (!col[id]) {
          col[id] = {
            id,
            rarity: (c && c.rarity) || 'N',
            type: (c && c.type) || '效果',
            count: 0,
            firstObtainedAt: p.openedAt || '',
            lastObtainedAt: p.openedAt || '',
          };
        }
        col[id].count += 1;
        if (p.openedAt) col[id].lastObtainedAt = p.openedAt;
      }
    }
    return col;
  }

  function normalizeState(raw) {
    const base = {
      version: 1,
      coins: 0,
      totalEarnedCoins: 0,
      totalSpentCoins: 0,
      totalChestsOpened: 0,
      totalPacksOpened: 0,
      updatedAt: nowIso(),
      reminders: [],
      coinHistory: [],
      packHistory: [],
      cardCollection: {},
      deletedIds: [],
      bugReports: [],
    };
    if (!raw || typeof raw !== 'object') return base;
    const reminders = Array.isArray(raw.reminders) ? raw.reminders.filter((r) => r && r.id) : [];
    const coinHistory = Array.isArray(raw.coinHistory) ? raw.coinHistory.filter((h) => h && h.id) : [];
    const packHistory = Array.isArray(raw.packHistory) ? raw.packHistory.filter((p) => p && p.id) : [];
    const deletedIds = Array.isArray(raw.deletedIds) ? Array.from(new Set(raw.deletedIds.map(String))) : [];
    const bugReports = Array.isArray(raw.bugReports) ? raw.bugReports.filter((b) => b && b.id) : [];

    const historyEarned = coinHistory.reduce((s, h) => s + (Number(h.coins) || 0), 0);
    const totalSpentCoins = packHistory.reduce((s, p) => s + (Number(p.cost) || 0), 0);
    const totalEarnedCoins = coinHistory.length > 0
      ? Math.max(historyEarned, Number(raw.totalEarnedCoins) || 0)
      : Math.max(Number(raw.totalEarnedCoins) || 0, (Number(raw.coins) || 0) + totalSpentCoins);
    const coins = Math.max(0, totalEarnedCoins - totalSpentCoins);
    const cardCollection = rebuildCardCollection(packHistory);

    const priority = { chest_ready: 0, pushed: 1, pending: 2, opened: 3 };
    reminders.sort((a, b) => {
      const pa = priority[a.status] ?? 9;
      const pb = priority[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      if (a.status === 'opened') {
        return String(b.chestOpenedAt || '').localeCompare(String(a.chestOpenedAt || ''));
      }
      return parseLocalMillis(a.date, a.time) - parseLocalMillis(b.date, b.time);
    });

    return {
      version: 1,
      coins,
      totalEarnedCoins,
      totalSpentCoins,
      totalChestsOpened: coinHistory.length,
      totalPacksOpened: packHistory.length,
      updatedAt: raw.updatedAt || base.updatedAt,
      reminders,
      coinHistory,
      packHistory,
      cardCollection,
      deletedIds,
      bugReports,
    };
  }

  function normalizeCatalogItem(raw) {
    return {
      id: String(raw.id),
      rarity: raw.r || raw.rarity || 'N',
      type: raw.t || raw.type || '效果',
      name: raw.n || raw.name || `决斗卡 #${raw.id}`,
      typeLine: raw.tl || raw.typeLine || `[${raw.t || raw.type || '效果'}]`,
      desc: raw.d || raw.desc || '暂无详细效果文本。',
      pdesc: raw.p || raw.pdesc || '',
      atkText: raw.a || raw.atkText || '',
      darkTitle: Boolean(raw.dt || raw.darkTitle),
    };
  }

  function enrichCard(cardLike) {
    const id = String((cardLike && cardLike.id) || '');
    const meta = catalogMap[id] || {};
    const type = (cardLike && cardLike.type) || meta.type || '效果';
    return {
      ...cardLike,
      id,
      rarity: (cardLike && cardLike.rarity) || meta.rarity || 'N',
      type,
      img: `https://appassets.local/cards/${id}.${cardExt}`,
      name: meta.name || `决斗卡 #${id}`,
      typeLine: meta.typeLine || `[${type}]`,
      desc: meta.desc || '暂无详细效果文本。',
      pdesc: meta.pdesc || '',
      atkText: meta.atkText || '',
      darkTitle: Boolean(meta.darkTitle),
    };
  }

  function renderYgoCardInnerHtml(card, sizeClass, extraTopRightHtml, extraBottomRightHtml) {
    return `
      <img src="${card.img}" loading="lazy" alt="${escapeHtml(card.name)}" />
      <div class="ov-name ${sizeClass} ${card.darkTitle ? 'light' : ''}">${escapeHtml(card.name)}</div>
      <div class="ov-box">
        <div class="ov-desc ${sizeClass}">${escapeHtml(card.desc)}</div>
        ${card.atkText ? `<div class="ov-atk ${sizeClass}">${escapeHtml(card.atkText)}</div>` : ''}
      </div>
      <div class="rarity-tag tag-${card.rarity}">${card.rarity}</div>
      ${extraTopRightHtml || ''}
      ${extraBottomRightHtml || ''}
    `;
  }

  // --- Rendering ---
  function renderAll() {
    renderHome();
    renderCardsPage();
    renderTreasury();
    renderSettingsPermissions();
    renderBugList();
  }

  function syncFilterBarUi() {
    document.querySelectorAll('#home-filter-bar .filter-tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.filter === homeFilter)
    );
    document.querySelectorAll('#album-filter-bar .filter-tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.rarity === albumFilter)
    );
  }

  function renderHome() {
    const reminders = state.reminders || [];
    const chestCount = reminders.filter((r) => r.status === 'chest_ready').length;
    const pendingCount = reminders.filter((r) => r.status === 'pending').length;
    const pushedCount = reminders.filter((r) => r.status === 'pushed').length;
    const openedCount = reminders.filter((r) => r.status === 'opened').length;

    document.getElementById('home-coins').textContent = state.coins;
    document.getElementById('home-chest-count').textContent = chestCount;
    document.getElementById('home-pending-count').textContent = pendingCount;
    document.getElementById('fc-all').textContent = reminders.length;
    document.getElementById('fc-chest').textContent = chestCount;
    document.getElementById('fc-active').textContent = pendingCount + pushedCount;
    document.getElementById('fc-opened').textContent = openedCount;

    const goCards = document.getElementById('home-go-cards');
    goCards.classList.toggle('hidden', state.coins < PACK_COST);

    let list = reminders;
    if (homeFilter === 'chest_ready') list = reminders.filter((r) => r.status === 'chest_ready');
    else if (homeFilter === 'active') list = reminders.filter((r) => r.status === 'pending' || r.status === 'pushed');
    else if (homeFilter === 'opened') list = reminders.filter((r) => r.status === 'opened');

    const container = document.getElementById('reminder-list');
    if (list.length === 0) {
      container.innerHTML = `<div class="card panel empty"><div class="empty-icon">📭</div><div>当前分类暂无待办，选个日期时间记一件吧～</div></div>`;
      return;
    }

    container.innerHTML = list.map((item) => {
      if (item.status === 'chest_ready') {
        return `
          <div class="chest-card" data-open-chest="${escapeHtml(item.id)}">
            <div class="bet">
              <span class="status-tag st-chest">🎁 通知已点开 · 变身神秘宝箱</span>
              <strong style="font-size:12px;color:#b45309;">随机 30~100 🪙</strong>
            </div>
            <div class="chest-body">
              <div class="chest-art">🎁</div>
              <div style="flex:1;min-width:0;">
                <div class="chest-title">${escapeHtml(item.title)}</div>
                ${item.note ? `<div class="chest-note">${escapeHtml(item.note)}</div>` : ''}
                <div class="chest-meta">原计划：${escapeHtml(item.date)} ${escapeHtml(item.time)}</div>
              </div>
            </div>
            <div class="chest-cta">点击开启宝箱，领取随机金币 ›</div>
          </div>
        `;
      }

      const tagClass = item.status === 'pending' ? 'st-pending' : (item.status === 'pushed' ? 'st-pushed' : 'st-opened');
      const tagText = item.status === 'pending'
        ? '⏳ 等待到点提醒'
        : (item.status === 'pushed' ? '🔔 通知已弹出' : `✅ 已开箱 +${item.rewardCoins || 0} 🪙`);
      const extraMeta = item.status === 'pending'
        ? scheduleHint(item.date, item.time)
        : (item.status === 'pushed' ? `响铃于 ${formatReadable(item.pushedAt)}` : `开箱于 ${formatReadable(item.chestOpenedAt)}`);

      const pushedBlock = item.status === 'pushed' ? `
        <div class="pushed-box">
          <div>点击状态栏通知会自动变宝箱；若已划掉通知，也可点下方直接变宝箱：</div>
          <button class="btn-primary full-btn mt8" style="height:36px;font-size:12px;" data-unlock-manual="${escapeHtml(item.id)}">🎁 我已查看通知 › 立即变宝箱</button>
        </div>
      ` : '';

      return `
        <div class="card todo-card">
          <div class="bet">
            <span class="status-tag ${tagClass}">${tagText}</span>
            <button class="del-btn" data-del-id="${escapeHtml(item.id)}">删除</button>
          </div>
          <div class="todo-title">${escapeHtml(item.title)}</div>
          ${item.note ? `<div class="todo-note">${escapeHtml(item.note)}</div>` : ''}
          <div class="todo-meta">📅 ${escapeHtml(item.date)} ${escapeHtml(item.time)} · ${escapeHtml(extraMeta)}</div>
          ${pushedBlock}
        </div>
      `;
    }).join('');
  }

  function renderCardsPage() {
    document.getElementById('cards-coins').textContent = state.coins;
    document.getElementById('catalog-size').textContent = catalog.length;
    document.getElementById('catalog-size-2').textContent = catalog.length;
    document.getElementById('packs-opened').textContent = state.totalPacksOpened;

    const buyBtn = document.getElementById('btn-buy-pack');
    if (state.coins >= PACK_COST) {
      buyBtn.className = 'buy-btn ready';
      buyBtn.textContent = '✨ 消耗 100 金币购买 1 包（10 张）';
    } else {
      buyBtn.className = 'buy-btn locked';
      buyBtn.textContent = `金币不足，还差 ${PACK_COST - state.coins} 🪙（去开待办宝箱赚金币）`;
    }

    const col = state.cardCollection || {};
    const counts = { UR: 0, SR: 0, R: 0, N: 0 };
    let totalCopies = 0;
    const allOwned = Object.values(col)
      .filter((e) => e && e.count > 0)
      .map((e) => {
        const enriched = enrichCard(e);
        if (counts[enriched.rarity] !== undefined) counts[enriched.rarity] += 1;
        totalCopies += e.count;
        return enriched;
      })
      .sort((a, b) => {
        const oa = RARITY_ORDER[a.rarity] ?? 9;
        const ob = RARITY_ORDER[b.rarity] ?? 9;
        if (oa !== ob) return oa - ob;
        return Number(a.id) - Number(b.id);
      });

    document.getElementById('owned-unique').textContent = allOwned.length;
    document.getElementById('owned-copies').textContent = totalCopies;
    document.getElementById('rc-ALL').textContent = allOwned.length;
    document.getElementById('rc-UR').textContent = counts.UR;
    document.getElementById('rc-SR').textContent = counts.SR;
    document.getElementById('rc-R').textContent = counts.R;
    document.getElementById('rc-N').textContent = counts.N;

    const kw = albumSearch.trim().toLowerCase();
    const filtered = allOwned.filter((c) => {
      if (albumFilter !== 'ALL' && c.rarity !== albumFilter) return false;
      if (!kw) return true;
      return c.name.toLowerCase().includes(kw) || c.desc.toLowerCase().includes(kw) || c.id.includes(kw);
    });

    const grid = document.getElementById('album-grid');
    const empty = document.getElementById('album-empty');
    const moreBtn = document.getElementById('btn-album-more');
    if (filtered.length === 0) {
      grid.innerHTML = '';
      moreBtn.classList.add('hidden');
      empty.classList.remove('hidden');
      document.getElementById('album-empty-text').textContent =
        allOwned.length === 0 ? '还没有抽到卡牌，攒够 100 金币来开第一包吧！' : '没有符合筛选条件的已收集卡牌';
      return;
    }

    empty.classList.add('hidden');
    const visibleSlice = filtered.slice(0, albumLimit);
    grid.innerHTML = visibleSlice.map((card) => `
      <div class="album-item" data-preview-id="${card.id}">
        <div class="ygo-card face-${card.rarity}">
          ${renderYgoCardInnerHtml(card, 'sm', '', `<div class="count-tag">×${card.count}</div>`)}
        </div>
        <div class="card-caption">${escapeHtml(card.name)}</div>
      </div>
    `).join('');

    if (filtered.length > albumLimit) {
      moreBtn.textContent = `加载更多（已显示 ${visibleSlice.length} / ${filtered.length} 张）`;
      moreBtn.classList.remove('hidden');
    } else {
      moreBtn.classList.add('hidden');
    }
  }

  function renderTreasury() {
    document.getElementById('vault-coins').textContent = state.coins;
    document.getElementById('vault-earned').textContent = state.totalEarnedCoins;
    document.getElementById('vault-chests').textContent = state.totalChestsOpened;
    document.getElementById('vault-packs').textContent = state.totalPacksOpened;
    document.getElementById('btn-vault-cards').textContent =
      state.coins >= PACK_COST ? '✨ 立即去抽 1 包卡（100 金币 / 10 张）›' : '查看抽卡卡册（满 100 🪙 可抽 1 包）›';

    const earn = (state.coinHistory || []).map((h) => {
      const amt = Number(h.coins) || 0;
      const tier = getRewardTier(amt);
      return {
        kind: 'earn',
        title: `宝箱：${h.title || '待办提醒'}`,
        sub: `${formatReadable(h.openedAt)} · ${tier.emoji} ${tier.label}`,
        amount: amt,
        rawTime: h.openedAt || '',
      };
    });

    const spend = (state.packHistory || []).map((p) => {
      const cards = p.cards || [];
      const ur = cards.filter((c) => c.rarity === 'UR').length;
      const sr = cards.filter((c) => c.rarity === 'SR').length;
      return {
        kind: 'spend',
        title: `购买游戏王卡包（${cards.length || 10} 张）`,
        sub: `${formatReadable(p.openedAt)} · 抽中 UR ×${ur} · SR ×${sr}`,
        amount: Number(p.cost) || PACK_COST,
        rawTime: p.openedAt || '',
      };
    });

    const ledger = [...earn, ...spend].sort((a, b) => String(b.rawTime).localeCompare(String(a.rawTime)));
    const container = document.getElementById('ledger-list');
    if (ledger.length === 0) {
      container.innerHTML = '<div class="empty">还没有金币收支记录，开启一个待办宝箱吧！</div>';
      return;
    }

    container.innerHTML = ledger.map((item) => `
      <div class="ledger-row bet">
        <div style="flex:1;min-width:0;">
          <div class="ledger-title">${escapeHtml(item.title)}</div>
          <div class="ledger-sub">${escapeHtml(item.sub)}</div>
        </div>
        <div class="ledger-amt ${item.kind === 'spend' ? 'spend' : ''}">${item.kind === 'spend' ? '-' : '+'}${item.amount} 🪙</div>
      </div>
    `).join('');
  }

  function renderSettingsPermissions() {
    if (!hasNative) {
      document.getElementById('perm-notif-status').textContent = '浏览器预览模式';
      document.getElementById('perm-battery-status').textContent = '浏览器预览模式';
      return;
    }
    try {
      const perm = JSON.parse(window.AndroidBridge.getPermissionStatus());
      document.getElementById('perm-notif-status').textContent = perm.notificationsEnabled ? '✅ 已开启' : '⚠️ 未开启（点击右侧开启）';
      document.getElementById('perm-battery-status').textContent = perm.ignoringBatteryOptimizations ? '✅ 已加入电池白名单' : '⚠️ 建议设为无限制防杀后台';
      document.getElementById('perm-alarm-status').textContent = perm.exactAlarmAllowed !== false ? '✅ 已允许精准闹钟' : '⚠️ 未开启（必须开启才能准点响）';
      const banner = document.getElementById('perm-banner');
      banner.classList.toggle('hidden', perm.notificationsEnabled && perm.ignoringBatteryOptimizations && perm.exactAlarmAllowed !== false);
    } catch (_) {}
  }

  function renderBugList() {
    const bugs = state.bugReports || [];
    document.getElementById('bug-count-pill').textContent = `${bugs.length} 条`;
    document.getElementById('btn-clear-bugs').classList.toggle('hidden', bugs.length === 0);

    const listEl = document.getElementById('bug-list');
    if (bugs.length === 0) {
      listEl.innerHTML = '<div class="sub" style="text-align:center;padding:12px 0;">暂无问题记录，碰到 Bug 随时点上方按钮记下来</div>';
      return;
    }

    listEl.innerHTML = bugs.map((b) => `
      <div class="bug-item">
        <div class="bug-item-head">
          <div>
            <span class="bug-cat-tag">${escapeHtml(b.category || '其他')}</span>
            <span class="bug-time" style="margin-left:6px;">${escapeHtml(formatReadable(b.createdAt))}</span>
          </div>
          <button class="del-btn" data-del-bug="${escapeHtml(b.id)}">删除</button>
        </div>
        <div class="bug-body">${escapeHtml(b.content)}</div>
      </div>
    `).join('');
  }

  function buildAllBugsReportText() {
    const bugs = state.bugReports || [];
    let envLine = `App v${APP_VERSION} | 卡池 ${catalog.length} 张`;
    if (hasNative) {
      try {
        const perm = JSON.parse(window.AndroidBridge.getPermissionStatus());
        envLine += ` | Android API ${perm.sdkInt} | 通知:${perm.notificationsEnabled ? '开' : '关'} | 电池白名单:${perm.ignoringBatteryOptimizations ? '开' : '关'}`;
      } catch (_) {}
    }

    const lines = [
      `# Auto Minder 安卓版 Bug / 需求记录（共 ${bugs.length} 条）`,
      `导出时间：${formatReadable(nowIso())}`,
      `环境信息：${envLine}`,
      '',
    ];
    bugs.forEach((b, idx) => {
      lines.push(`${idx + 1}. [${b.category || '其他'}] (${formatReadable(b.createdAt)})`);
      lines.push(`   ${String(b.content || '').replace(/\n/g, '\n   ')}`);
    });
    return lines.join('\n');
  }

  // --- Actions ---
  function switchTab(tab, persist) {
    const valid = ['home', 'cards', 'treasury', 'settings'];
    const target = valid.includes(tab) ? tab : 'home';
    activeTab = target;
    document.querySelectorAll('.tab-page').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    document.querySelectorAll('.tabbar-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
    window.scrollTo(0, 0);
    if (persist !== false) {
      bridgeSaveConfig({ lastTab: target });
    }
  }

  function addReminder() {
    const title = document.getElementById('input-title').value.trim();
    const note = document.getElementById('input-note').value.trim();
    const date = document.getElementById('input-date').value;
    const time = document.getElementById('input-time').value || config.defaultTime || '08:00';
    if (!title) { showToast('请先写下要提醒的事情'); return; }
    if (!date) { showToast('请选择提醒日期'); return; }

    const item = {
      id: randomId('rem'),
      title,
      note,
      date,
      time,
      status: 'pending',
      createdAt: nowIso(),
      pushedAt: null,
      openedAt: null,
      chestOpenedAt: null,
      rewardCoins: null,
    };
    state.reminders.unshift(item);
    state.updatedAt = nowIso();
    bridgeSaveState(state);

    document.getElementById('input-title').value = '';
    document.getElementById('input-note').value = '';
    renderAll();
    vibrate(25);
    showToast(`已设置 ${date} ${time} 精准提醒`);
  }

  function openChest(reminderId) {
    if (chestOpeningLock) return;
    const target = state.reminders.find((r) => r.id === reminderId);
    if (!target || target.status !== 'chest_ready') return;

    chestOpeningLock = true;
    vibrate(45);

    const modal = document.getElementById('chest-modal');
    const stage1 = document.getElementById('chest-opening-stage');
    const stage2 = document.getElementById('chest-reward-stage');
    stage1.classList.remove('hidden');
    stage2.classList.add('hidden');
    modal.classList.remove('hidden');

    setTimeout(() => {
      const reward = rollChestCoins();
      const tier = getRewardTier(reward);
      const now = nowIso();
      target.status = 'opened';
      target.rewardCoins = reward;
      target.chestOpenedAt = now;
      if (!state.coinHistory.some((h) => h.reminderId === target.id)) {
        state.coinHistory.unshift({
          id: `hist_${target.id}`,
          reminderId: target.id,
          title: target.title,
          coins: reward,
          openedAt: now,
        });
      }
      state.updatedAt = now;
      bridgeSaveState(state);
      renderAll();

      document.getElementById('chest-tier-badge').textContent = `${tier.emoji} ${tier.label}`;
      document.getElementById('chest-reward-num').textContent = `+${reward}`;
      document.getElementById('chest-reward-title').textContent = `来自待办：${target.title}`;
      document.getElementById('chest-reward-total').textContent = `当前可用金币：${state.coins} 🪙`;

      stage1.classList.add('hidden');
      stage2.classList.remove('hidden');
      vibrate(reward >= 80 ? 80 : 35);
      chestOpeningLock = false;
    }, 520);
  }

  function drawTenCards() {
    const buckets = { UR: [], SR: [], R: [], N: [] };
    for (const c of catalog) {
      (buckets[c.rarity] || buckets.N).push(c);
    }
    const drawn = [];
    const seen = {};
    for (let slot = 0; slot < CARDS_PER_PACK; slot++) {
      const r = Math.random();
      let rarity;
      if (slot === CARDS_PER_PACK - 1) {
        rarity = r < 0.2 ? 'UR' : 'SR';
      } else if (r < 0.06) rarity = 'UR';
      else if (r < 0.22) rarity = 'SR';
      else if (r < 0.55) rarity = 'R';
      else rarity = 'N';

      const pool = buckets[rarity].length ? buckets[rarity] : catalog;
      let picked = pool[Math.floor(Math.random() * pool.length)];
      for (let t = 0; t < 5 && (seen[picked.id] || 0) >= 2 && pool.length > 2; t++) {
        picked = pool[Math.floor(Math.random() * pool.length)];
      }
      seen[picked.id] = (seen[picked.id] || 0) + 1;
      drawn.push(enrichCard(picked));
    }
    return drawn;
  }

  function buyPack() {
    if (state.coins < PACK_COST) {
      showToast(`还差 ${PACK_COST - state.coins} 金币，去开宝箱赚金币吧`);
      return;
    }
    if (catalog.length === 0) {
      showToast('卡池正在加载，请稍等');
      return;
    }

    const drawn = drawTenCards();
    const existing = state.cardCollection || {};
    const seenInPack = {};
    const annotated = drawn.map((c, idx) => {
      const isNew = !existing[c.id] && !seenInPack[c.id];
      seenInPack[c.id] = true;
      return { ...c, slot: idx, isNew, revealed: false };
    });

    const now = nowIso();
    state.packHistory.unshift({
      id: randomId('pack'),
      cost: PACK_COST,
      cardCount: CARDS_PER_PACK,
      openedAt: now,
      cards: annotated.map((c) => ({ id: c.id, rarity: c.rarity, type: c.type })),
    });
    state.updatedAt = now;
    bridgeSaveState(state);
    renderAll();

    vibrate(45);
    currentPackReveal = annotated;
    renderPackModal();
    document.getElementById('pack-modal').classList.remove('hidden');
  }

  function renderPackModal() {
    if (!currentPackReveal) return;
    const revealedCount = currentPackReveal.filter((c) => c.revealed).length;
    document.getElementById('pm-revealed').textContent = revealedCount;
    document.getElementById('pm-coins').textContent = state.coins;

    const renderSlot = (card, idx, sizeClass) => {
      if (!card.revealed) {
        const label = idx === 9
          ? '点击揭晓压轴闪卡'
          : (card.rarity === 'UR' ? '✦ 虹光 ✦' : (card.rarity === 'SR' ? '★ 金光 ★' : '点击翻开'));
        return `
          <div class="card-back back-${card.rarity}" data-reveal-slot="${idx}">
            <div class="back-oval"></div>
            <div class="back-label">${label}</div>
          </div>
        `;
      }
      return `
        <div class="ygo-card face-${card.rarity}" data-reveal-slot="${idx}">
          ${renderYgoCardInnerHtml(card, sizeClass, card.isNew ? '<div class="new-tag">NEW</div>' : '', '')}
        </div>
      `;
    };

    document.getElementById('reveal-grid').innerHTML = currentPackReveal
      .slice(0, 9)
      .map((c, idx) => renderSlot(c, idx, 'sm'))
      .join('');
    document.getElementById('finale-slot').innerHTML = renderSlot(currentPackReveal[9], 9, 'md');

    const allDone = revealedCount >= CARDS_PER_PACK;
    document.getElementById('btn-reveal-all').classList.toggle('hidden', allDone);
    document.getElementById('pm-done-row').classList.toggle('hidden', !allDone);
    document.getElementById('btn-buy-another').classList.toggle('hidden', state.coins < PACK_COST);
  }

  function openPreview(cardId) {
    const owned = (state.cardCollection && state.cardCollection[cardId]) || { id: cardId, count: 1 };
    const card = enrichCard(owned);
    document.getElementById('preview-card-wrap').innerHTML = `
      <div class="ygo-card face-${card.rarity}">
        ${renderYgoCardInnerHtml(card, 'lg', '', '')}
      </div>
    `;
    document.getElementById('detail-name').textContent = card.name;
    document.getElementById('detail-own').textContent = `持有 ×${card.count || 1}`;
    document.getElementById('detail-type').textContent = card.typeLine;

    const pEl = document.getElementById('detail-pdesc');
    if (card.pdesc) {
      pEl.textContent = `【灵摆效果】${card.pdesc}`;
      pEl.classList.remove('hidden');
    } else {
      pEl.classList.add('hidden');
    }
    document.getElementById('detail-desc').textContent = card.desc;
    document.getElementById('preview-modal').classList.remove('hidden');
  }

  function createDemoChests(count) {
    const samples = [
      '演练宝箱 1：早起喝一杯温水',
      '演练宝箱 2：午间起身活动肩颈',
      '演练宝箱 3：睡前整理明日计划',
    ];
    const today = todayYMD();
    const now = nowIso();
    for (let i = 0; i < count; i++) {
      state.reminders.unshift({
        id: randomId('demo'),
        title: samples[i % samples.length],
        note: '点开随机获得 30~100 金币，攒够 100 金币去抽 10 张游戏王实卡！',
        date: today,
        time: config.defaultTime || '08:00',
        status: 'chest_ready',
        createdAt: now,
        pushedAt: now,
        openedAt: now,
        chestOpenedAt: null,
        rewardCoins: null,
      });
    }
    bridgeSaveState(state);
    renderAll();
    switchTab('home');
    showToast(`🎁 已生成 ${count} 个待开宝箱！`);
  }

  function triggerThreeSecNotificationTest() {
    const now = new Date(Date.now() + 3000);
    const id = randomId('testnotif');
    const title = '3 秒实测提醒：点开本通知变宝箱';
    const note = '点击通知进入 App 后，这条待办将自动变身发光宝箱！';
    state.reminders.unshift({
      id,
      title,
      note,
      date: todayYMD(),
      time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
      status: 'pending',
      createdAt: nowIso(),
      pushedAt: null,
      openedAt: null,
      chestOpenedAt: null,
      rewardCoins: null,
    });
    bridgeSaveState(state);
    if (hasNative) {
      window.AndroidBridge.scheduleQuickTest(id, title, note, 3);
      showToast('3 秒后将弹出真实系统通知，请点开通知测试！');
    } else {
      showToast('仅在安卓真机上弹出系统通知');
    }
    renderAll();
    switchTab('home');
  }

  function copyText(text, successMsg) {
    if (hasNative) {
      window.AndroidBridge.copyToClipboard(text);
      showToast(successMsg);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      showToast(successMsg);
    }
  }

  // --- Native callbacks ---
  window.onNativeStateRefresh = function (unlockedId) {
    state = bridgeGetState();
    renderAll();
    if (unlockedId) {
      switchTab('home', false);
      if (homeFilter === 'opened') {
        homeFilter = 'chest_ready';
        syncFilterBarUi();
      }
      renderHome();
      showToast('🎁 已收到通知，该待办已变身神秘宝箱！');
    }
  };

  window.onUpdateCheckResult = function (res) {
    const btn = document.getElementById('btn-check-update');
    btn.disabled = false;
    btn.textContent = '🔄 检查最新版本';

    if (!res || !res.ok) {
      showToast((res && res.error) || '检查更新失败');
      return;
    }

    latestReleaseInfo = res;
    const box = document.getElementById('update-result-box');
    const titleEl = document.getElementById('update-title');
    const sizeEl = document.getElementById('update-size');
    const notesEl = document.getElementById('update-notes');
    const installBtn = document.getElementById('btn-install-update');
    const sizeMB = res.apkSize > 0 ? `${(res.apkSize / (1024 * 1024)).toFixed(1)} MB` : '';

    titleEl.textContent = res.hasUpdate
      ? `🎉 发现新版本 ${res.tagName}`
      : `✅ 已是最新版本 (${res.tagName})`;
    sizeEl.textContent = sizeMB;
    notesEl.textContent = res.notes || '无更新说明';
    installBtn.textContent = res.hasUpdate
      ? `⬇️ 下载并覆盖安装 ${res.tagName}`
      : `🔄 重新下载并覆盖安装 ${res.tagName}`;
    box.classList.remove('hidden');
    showToast(res.hasUpdate ? `发现新版本 ${res.tagName}！` : '当前已是最新版本');
  };

  window.onUpdateDownloadProgress = function (pct, downloadedBytes, totalBytes) {
    const wrap = document.getElementById('update-progress-wrap');
    const bar = document.getElementById('update-progress-bar');
    const txt = document.getElementById('update-progress-text');
    wrap.classList.remove('hidden');
    const dlMB = (downloadedBytes / (1024 * 1024)).toFixed(1);
    if (totalBytes > 0 && pct >= 0) {
      const totMB = (totalBytes / (1024 * 1024)).toFixed(1);
      bar.style.width = `${Math.min(100, pct)}%`;
      txt.textContent = `正在下载更新包：${pct}%（${dlMB} / ${totMB} MB）`;
    } else {
      bar.style.width = '50%';
      txt.textContent = `正在下载更新包：${dlMB} MB...`;
    }
  };

  window.onUpdateDownloadDone = function (ok, msg) {
    downloadingUpdate = false;
    const installBtn = document.getElementById('btn-install-update');
    installBtn.disabled = false;
    if (ok) {
      installBtn.textContent = '✅ 下载完成，请在系统弹窗点「更新」';
      showToast('下载完成，正在调起系统覆盖安装...');
    } else if (msg === 'NEED_INSTALL_PERMISSION') {
      installBtn.textContent = '⬇️ 授权后点此继续下载安装';
      showToast('请先在系统页允许「安装未知应用」，返回后再点一次！');
    } else {
      installBtn.textContent = '⬇️ 重试下载并覆盖安装';
      showToast(msg || '下载失败');
    }
  };

  window.handleAndroidBack = function () {
    const modals = ['preview-modal', 'bug-modal', 'import-modal', 'pack-modal', 'chest-modal'];
    for (const id of modals) {
      const el = document.getElementById(id);
      if (el && !el.classList.contains('hidden')) {
        if (id === 'chest-modal' && chestOpeningLock) return true;
        el.classList.add('hidden');
        return true;
      }
    }
    if (activeTab !== 'home') {
      switchTab('home');
      return true;
    }
    return false;
  };

  // --- Event wiring ---
  function bindEvents() {
    document.querySelectorAll('.tabbar-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('home-go-cards').addEventListener('click', () => switchTab('cards'));
    document.getElementById('btn-vault-cards').addEventListener('click', () => switchTab('cards'));
    document.getElementById('btn-banner-perm').addEventListener('click', () => switchTab('settings'));
    document.getElementById('btn-add-reminder').addEventListener('click', addReminder);

    document.getElementById('home-filter-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-tab');
      if (!btn) return;
      homeFilter = btn.dataset.filter;
      bridgeSaveConfig({ lastHomeFilter: homeFilter });
      syncFilterBarUi();
      renderHome();
    });

    document.getElementById('reminder-list').addEventListener('click', (e) => {
      const chestEl = e.target.closest('[data-open-chest]');
      if (chestEl) {
        openChest(chestEl.dataset.openChest);
        return;
      }
      const unlockEl = e.target.closest('[data-unlock-manual]');
      if (unlockEl) {
        const id = unlockEl.dataset.unlockManual;
        const target = state.reminders.find((r) => r.id === id);
        if (target && target.status !== 'opened') {
          target.status = 'chest_ready';
          target.openedAt = nowIso();
          bridgeSaveState(state);
          renderAll();
          showToast('🎁 已变身宝箱，点击开启！');
        }
        return;
      }
      const delEl = e.target.closest('[data-del-id]');
      if (delEl) {
        const id = delEl.dataset.delId;
        if (confirm('确认删除这条待办吗？（已获得的金币不会减少）')) {
          if (hasNative) window.AndroidBridge.cancelAlarm(id);
          state.reminders = state.reminders.filter((r) => r.id !== id);
          if (!state.deletedIds.includes(id)) state.deletedIds.push(id);
          bridgeSaveState(state);
          renderAll();
        }
      }
    });

    document.getElementById('btn-close-chest').addEventListener('click', () => {
      if (!chestOpeningLock) document.getElementById('chest-modal').classList.add('hidden');
    });

    // Cards events
    document.getElementById('btn-buy-pack').addEventListener('click', buyPack);
    document.getElementById('btn-buy-another').addEventListener('click', buyPack);
    document.getElementById('btn-close-pack').addEventListener('click', () => {
      document.getElementById('pack-modal').classList.add('hidden');
    });

    document.getElementById('btn-reveal-all').addEventListener('click', () => {
      if (!currentPackReveal) return;
      currentPackReveal.forEach((c) => { c.revealed = true; });
      vibrate(45);
      renderPackModal();
    });

    document.getElementById('pack-modal').addEventListener('click', (e) => {
      const slotEl = e.target.closest('[data-reveal-slot]');
      if (!slotEl || !currentPackReveal) return;
      const idx = Number(slotEl.dataset.revealSlot);
      const card = currentPackReveal[idx];
      if (!card) return;
      if (card.revealed) {
        openPreview(card.id);
      } else {
        card.revealed = true;
        vibrate(card.rarity === 'UR' ? 75 : 25);
        renderPackModal();
      }
    });

    document.getElementById('album-filter-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-tab');
      if (!btn) return;
      albumFilter = btn.dataset.rarity;
      albumLimit = ALBUM_PAGE_SIZE;
      bridgeSaveConfig({ lastAlbumFilter: albumFilter });
      syncFilterBarUi();
      renderCardsPage();
    });

    document.getElementById('album-search').addEventListener('input', (e) => {
      albumSearch = e.target.value || '';
      albumLimit = ALBUM_PAGE_SIZE;
      renderCardsPage();
    });

    document.getElementById('btn-album-more').addEventListener('click', () => {
      albumLimit += ALBUM_PAGE_SIZE;
      renderCardsPage();
    });

    document.getElementById('album-grid').addEventListener('click', (e) => {
      const item = e.target.closest('[data-preview-id]');
      if (item) openPreview(item.dataset.previewId);
    });

    document.getElementById('btn-close-preview').addEventListener('click', () => {
      document.getElementById('preview-modal').classList.add('hidden');
    });
    document.getElementById('preview-modal').addEventListener('click', (e) => {
      if (e.target.id === 'preview-modal') e.target.classList.add('hidden');
    });

    // Settings & Permissions
    document.getElementById('btn-open-notif').addEventListener('click', () => {
      if (hasNative) window.AndroidBridge.openNotificationSettings();
    });
    document.getElementById('btn-open-battery').addEventListener('click', () => {
      if (hasNative) window.AndroidBridge.openBatterySettings();
    });
    document.getElementById('btn-open-alarm').addEventListener('click', () => {
      if (hasNative && window.AndroidBridge.openExactAlarmSettings) window.AndroidBridge.openExactAlarmSettings();
    });
    document.getElementById('btn-open-details').addEventListener('click', () => {
      if (hasNative && window.AndroidBridge.openAppDetailsSettings) window.AndroidBridge.openAppDetailsSettings();
    });
    document.getElementById('btn-test-notif-3s').addEventListener('click', triggerThreeSecNotificationTest);
    document.getElementById('btn-demo-1').addEventListener('click', () => createDemoChests(1));
    document.getElementById('btn-demo-3').addEventListener('click', () => createDemoChests(3));

    document.getElementById('btn-save-config').addEventListener('click', () => {
      const next = bridgeSaveConfig({
        defaultTime: document.getElementById('cfg-default-time').value || '08:00',
      });
      document.getElementById('input-time').value = next.defaultTime;
      showToast('设置已保存');
    });

    // Bug Tracker events
    document.getElementById('btn-open-bug-modal').addEventListener('click', () => {
      document.getElementById('bug-textarea').value = '';
      document.getElementById('bug-modal').classList.remove('hidden');
    });

    document.getElementById('bug-cat-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('.bug-cat');
      if (!btn) return;
      selectedBugCategory = btn.dataset.cat;
      document.querySelectorAll('#bug-cat-bar .bug-cat').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
    });

    document.getElementById('btn-cancel-bug').addEventListener('click', () => {
      document.getElementById('bug-modal').classList.add('hidden');
    });

    document.getElementById('btn-save-bug').addEventListener('click', () => {
      const content = document.getElementById('bug-textarea').value.trim();
      if (!content) { showToast('请先写下遇到的问题或建议'); return; }
      state.bugReports.unshift({
        id: randomId('bug'),
        category: selectedBugCategory,
        content,
        createdAt: nowIso(),
      });
      state.updatedAt = nowIso();
      bridgeSaveState(state);
      document.getElementById('bug-modal').classList.add('hidden');
      renderBugList();
      vibrate(25);
      showToast('已记录到 Bug 记录本');
    });

    document.getElementById('btn-copy-all-bugs').addEventListener('click', () => {
      if (!state.bugReports || state.bugReports.length === 0) {
        showToast('目前还没有记录任何 Bug');
        return;
      }
      copyText(buildAllBugsReportText(), `已复制全部 ${state.bugReports.length} 条 Bug 记录，可直接粘贴发送！`);
    });

    document.getElementById('bug-list').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-bug]');
      if (!del) return;
      const id = del.dataset.delBug;
      state.bugReports = (state.bugReports || []).filter((b) => b.id !== id);
      bridgeSaveState(state);
      renderBugList();
      showToast('已删除该条记录');
    });

    document.getElementById('btn-clear-bugs').addEventListener('click', () => {
      if (confirm('确认清空全部已记录的 Bug 吗？')) {
        state.bugReports = [];
        bridgeSaveState(state);
        renderBugList();
        showToast('已清空 Bug 记录');
      }
    });

    // OTA Update events
    document.getElementById('btn-save-update-cfg').addEventListener('click', () => {
      bridgeSaveConfig({
        updateOwner: document.getElementById('cfg-update-owner').value.trim() || 'kearcer',
        updateRepo: document.getElementById('cfg-update-repo').value.trim() || 'auto_minder',
      });
      showToast('更新源配置已保存');
    });

    document.getElementById('btn-check-update').addEventListener('click', () => {
      const owner = document.getElementById('cfg-update-owner').value.trim() || 'kearcer';
      const repo = document.getElementById('cfg-update-repo').value.trim() || 'auto_minder';
      bridgeSaveConfig({ updateOwner: owner, updateRepo: repo });
      if (!hasNative) {
        showToast('仅在安卓真机上支持在线覆盖升级');
        return;
      }
      const btn = document.getElementById('btn-check-update');
      btn.disabled = true;
      btn.textContent = '正在检查 GitHub Releases...';
      window.AndroidBridge.checkForUpdate(owner, repo);
    });

    document.getElementById('btn-install-update').addEventListener('click', () => {
      if (!latestReleaseInfo || downloadingUpdate) return;
      if (!hasNative) return;
      downloadingUpdate = true;
      const installBtn = document.getElementById('btn-install-update');
      installBtn.disabled = true;
      installBtn.textContent = '正在下载安装包...';
      document.getElementById('update-progress-wrap').classList.remove('hidden');
      document.getElementById('update-progress-bar').style.width = '2%';
      document.getElementById('update-progress-text').textContent = '连接 GitHub 下载中...';
      window.AndroidBridge.downloadAndInstallUpdate(latestReleaseInfo.apkBrowserUrl || '');
    });

    // Backup & Import
    document.getElementById('btn-export-json').addEventListener('click', () => {
      copyText(JSON.stringify(state, null, 2), '已复制全部备份 JSON 到剪贴板');
    });

    document.getElementById('btn-open-import').addEventListener('click', () => {
      document.getElementById('import-textarea').value = '';
      document.getElementById('import-modal').classList.remove('hidden');
    });
    document.getElementById('btn-cancel-import').addEventListener('click', () => {
      document.getElementById('import-modal').classList.add('hidden');
    });
    document.getElementById('btn-confirm-import').addEventListener('click', () => {
      try {
        const parsed = JSON.parse(document.getElementById('import-textarea').value.trim());
        bridgeSaveState(parsed);
        document.getElementById('import-modal').classList.add('hidden');
        renderAll();
        showToast('数据导入成功！已重新调度所有待提醒闹钟');
      } catch (_) {
        showToast('JSON 格式有误，请检查后重试');
      }
    });
  }

  async function init() {
    config = bridgeGetConfig();
    state = bridgeGetState();

    // Restore remembered filters and last opened tab
    const validHomeFilters = ['all', 'chest_ready', 'active', 'opened'];
    const validAlbumFilters = ['ALL', 'UR', 'SR', 'R', 'N'];
    homeFilter = validHomeFilters.includes(config.lastHomeFilter) ? config.lastHomeFilter : 'all';
    albumFilter = validAlbumFilters.includes(config.lastAlbumFilter) ? config.lastAlbumFilter : 'ALL';

    document.getElementById('input-date').value = todayYMD();
    document.getElementById('input-time').value = config.defaultTime || '08:00';
    document.getElementById('cfg-default-time').value = config.defaultTime || '08:00';
    document.getElementById('cfg-update-owner').value = config.updateOwner || 'kearcer';
    document.getElementById('cfg-update-repo').value = config.updateRepo || 'auto_minder';

    if (hasNative && window.AndroidBridge.getAppVersionInfo) {
      try {
        const vi = JSON.parse(window.AndroidBridge.getAppVersionInfo());
        document.getElementById('app-ver-pill').textContent = `v${vi.versionName} (Build ${vi.versionCode})`;
      } catch (_) {}
    }

    bindEvents();
    syncFilterBarUi();

    const pendingUnlock = hasNative ? window.AndroidBridge.consumePendingUnlockId() : '';
    if (pendingUnlock) {
      switchTab('home', false);
      if (homeFilter === 'opened') {
        homeFilter = 'chest_ready';
        syncFilterBarUi();
      }
    } else {
      switchTab(config.lastTab || 'home', false);
    }

    try {
      const resp = await fetch('https://appassets.local/cards/catalog.json');
      const data = await resp.json();
      cardExt = data.ext || 'webp';
      catalog = Array.isArray(data.cards) ? data.cards.map(normalizeCatalogItem) : [];
      catalogMap = {};
      for (const c of catalog) catalogMap[c.id] = c;
    } catch (_) {
      catalog = [];
    }

    renderAll();

    if (pendingUnlock) {
      showToast('🎁 通知已点开，该待办已变身神秘宝箱！');
    }
  }

  init();
})();
