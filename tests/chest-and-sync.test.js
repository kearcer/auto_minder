const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { encodeBase64, decodeBase64 } = require('../utils/base64');
const {
  MIN_COINS,
  MAX_COINS,
  rollChestCoins,
  openChestOnState,
  mergeStates,
  getUnlockCode,
  createEmptyState,
} = require('../utils/chest');
const {
  PACK_COST,
  CARDS_PER_PACK,
  getBundledCatalog,
  buyCardPackOnState,
} = require('../utils/cards');
const { parseBeijingTimestamp, formatDateYMD } = require('../utils/time');

function run(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

run('base64 roundtrip with Chinese and emoji', () => {
  const sample = JSON.stringify({
    title: '交水电费 🎁🪙',
    note: '自动推送测试\n第二行',
    coins: 188,
  });
  const encoded = encodeBase64(sample);
  const decoded = decodeBase64(encoded);
  assert.strictEqual(decoded, sample);
  assert.strictEqual(Buffer.from(encoded, 'base64').toString('utf8'), sample);
});

run('rollChestCoins strictly stays within 30..100 inclusive', () => {
  assert.strictEqual(rollChestCoins(() => 0), MIN_COINS);
  assert.strictEqual(rollChestCoins(() => 0.999999), MAX_COINS);
  for (let i = 0; i < 500; i++) {
    const val = rollChestCoins();
    assert.ok(Number.isInteger(val), 'reward must be integer');
    assert.ok(val >= 30 && val <= 100, `reward out of range: ${val}`);
  }
});

run('openChestOnState awards 30-100 coins, accumulates, and prevents double open', () => {
  let state = createEmptyState();
  state.reminders = [
    {
      id: 'rem_1',
      title: '吃维生素',
      date: '2026-12-15',
      time: '08:00',
      status: 'chest_ready',
      ackToken: 'abcd1234',
    },
    {
      id: 'rem_2',
      title: '给花浇水',
      date: '2026-12-16',
      time: '08:00',
      status: 'chest_ready',
      ackToken: 'ef567890',
    },
  ];

  const first = openChestOnState(state, 'rem_1', () => 0); // 30 coins
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.reward, 30);
  assert.strictEqual(first.state.coins, 30);
  assert.strictEqual(first.state.totalChestsOpened, 1);

  // Double opening same chest must fail
  const duplicate = openChestOnState(first.state, 'rem_1', () => 0.9);
  assert.strictEqual(duplicate.ok, false);
  assert.strictEqual(duplicate.state.coins, 30);

  // Opening second chest accumulates coins
  const second = openChestOnState(first.state, 'rem_2', () => 0.999); // 100 coins
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.reward, 100);
  assert.strictEqual(second.state.coins, 130);
  assert.strictEqual(second.state.totalChestsOpened, 2);
});

run('mergeStates upgrades status monotonically without losing local chest rewards or deletions', () => {
  const local = {
    version: 1,
    coins: 75,
    totalChestsOpened: 1,
    reminders: [
      {
        id: 'rem_a',
        title: '本地已开箱',
        date: '2026-12-14',
        time: '08:00',
        status: 'opened',
        rewardCoins: 75,
        chestOpenedAt: '2026-12-14T09:00:00+08:00',
      },
      {
        id: 'rem_b',
        title: '本地仍待推送',
        date: '2026-12-15',
        time: '08:00',
        status: 'pending',
      },
    ],
    coinHistory: [
      {
        id: 'hist_rem_a',
        reminderId: 'rem_a',
        title: '本地已开箱',
        coins: 75,
        openedAt: '2026-12-14T09:00:00+08:00',
      },
    ],
    deletedIds: ['rem_deleted'],
  };

  const remote = {
    version: 1,
    coins: 0,
    totalChestsOpened: 0,
    reminders: [
      {
        id: 'rem_a',
        title: '本地已开箱',
        date: '2026-12-14',
        time: '08:00',
        status: 'chest_ready',
      },
      {
        id: 'rem_b',
        title: '本地仍待推送',
        date: '2026-12-15',
        time: '08:00',
        status: 'chest_ready',
        pushedAt: '2026-12-15T08:01:00+08:00',
        openedAt: '2026-12-15T08:05:00+08:00',
      },
      {
        id: 'rem_deleted',
        title: '已删除不应复活',
        date: '2026-12-16',
        time: '08:00',
        status: 'pending',
      },
    ],
    coinHistory: [],
    deletedIds: [],
  };

  const merged = mergeStates(local, remote);
  assert.strictEqual(merged.coins, 75);
  assert.strictEqual(merged.totalChestsOpened, 1);
  assert.strictEqual(merged.reminders.length, 2);

  const map = Object.fromEntries(merged.reminders.map((r) => [r.id, r]));
  assert.strictEqual(map.rem_a.status, 'opened');
  assert.strictEqual(map.rem_a.rewardCoins, 75);
  assert.strictEqual(map.rem_b.status, 'chest_ready');
  assert.strictEqual(map.rem_deleted, undefined);
});

run('unlock code matches Python logic and Beijing time parser works', () => {
  assert.strictEqual(getUnlockCode({ ackToken: 'abcd1234ef567890' }), 'ABCD');
  const ts = parseBeijingTimestamp('2026-12-15', '08:00');
  assert.strictEqual(new Date(ts).toISOString(), '2026-12-15T00:00:00.000Z');
  assert.strictEqual(formatDateYMD(ts), '2026-12-15');
});

run('bundled 120-card catalog images all exist on disk with complete Chinese text', () => {
  const catalog = getBundledCatalog();
  assert.strictEqual(catalog.length, 120);
  const root = path.resolve(__dirname, '..');
  for (const card of catalog) {
    const filePath = path.join(root, card.img.replace(/^\//, ''));
    assert.ok(fs.existsSync(filePath), `Missing card asset: ${filePath}`);
    assert.ok(fs.statSync(filePath).size > 1000, `Card asset too small: ${filePath}`);
    assert.ok(card.name && !card.name.startsWith('决斗卡 #'), `Missing Chinese name for ${card.id}`);
    assert.ok(card.desc && card.desc.length > 0, `Missing Chinese effect text for ${card.id}`);
  }
  const bewd = catalog.find((c) => c.id === '4007');
  assert.strictEqual(bewd.name, '青眼白龙');
  assert.strictEqual(bewd.atkText, 'ATK/3000  DEF/2500');
});

run('buyCardPackOnState costs 100 coins, yields 10 cards with slot-10 SR/UR guarantee, and merges cleanly', () => {
  let state = createEmptyState();
  state.reminders = [
    { id: 'r1', title: '任务1', date: '2026-12-15', time: '08:00', status: 'chest_ready', ackToken: 'aaaa' },
    { id: 'r2', title: '任务2', date: '2026-12-15', time: '08:00', status: 'chest_ready', ackToken: 'bbbb' },
  ];

  // Open 1st chest for 80 coins -> still cannot buy 100-coin pack
  const c1 = openChestOnState(state, 'r1', () => 0.71); // 30 + floor(0.71*71) = 80
  assert.strictEqual(c1.ok, true);
  assert.strictEqual(c1.state.coins, 80);
  const failBuy = buyCardPackOnState(c1.state, getBundledCatalog());
  assert.strictEqual(failBuy.ok, false);
  assert.strictEqual(failBuy.state.coins, 80);

  // Open 2nd chest for 70 coins -> total 150 coins -> buy 1 pack (-100) -> 50 coins left
  const c2 = openChestOnState(c1.state, 'r2', () => 0.57); // 30 + floor(0.57*71) = 70
  assert.strictEqual(c2.state.coins, 150);

  const buy = buyCardPackOnState(c2.state, getBundledCatalog());
  assert.strictEqual(buy.ok, true);
  assert.strictEqual(buy.pack.cost, PACK_COST);
  assert.strictEqual(buy.pack.cards.length, CARDS_PER_PACK);
  assert.ok(['UR', 'SR'].includes(buy.pack.cards[9].rarity), '10th card must be SR or UR');
  assert.strictEqual(buy.state.coins, 50);
  assert.strictEqual(buy.state.totalEarnedCoins, 150);
  assert.strictEqual(buy.state.totalSpentCoins, 100);
  assert.strictEqual(buy.state.totalPacksOpened, 1);

  const totalOwned = Object.values(buy.state.cardCollection).reduce((s, item) => s + item.count, 0);
  assert.strictEqual(totalOwned, 10);

  // Merge with stale remote state that didn't know about the pack purchase -> spent coins stay deducted!
  const merged = mergeStates(buy.state, c2.state);
  assert.strictEqual(merged.coins, 50);
  assert.strictEqual(merged.totalPacksOpened, 1);
  assert.strictEqual(merged.totalSpentCoins, 100);
});
