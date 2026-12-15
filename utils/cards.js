const { BUNDLED_CARDS, SOURCE_TOTAL_COUNT } = require('./card-catalog');
const { normalizeState } = require('./chest');
const { formatIsoBeijing } = require('./time');

const PACK_COST = 100;
const CARDS_PER_PACK = 10;

const RARITY_META = {
  UR: { code: 'UR', label: 'UR 极稀有', order: 0 },
  SR: { code: 'SR', label: 'SR 超稀有', order: 1 },
  R: { code: 'R', label: 'R 稀有', order: 2 },
  N: { code: 'N', label: 'N 普通', order: 3 },
};

const CATALOG_MAP = (() => {
  const map = {};
  for (const card of BUNDLED_CARDS) {
    map[String(card.id)] = card;
  }
  return map;
})();

function getBundledCatalog() {
  return BUNDLED_CARDS;
}

function getCardImageUrl(cardId, baseUrl) {
  const cid = String(cardId);
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (cleanBase) {
    return `${cleanBase}/${cid}.jpg`;
  }
  const bundled = CATALOG_MAP[cid];
  if (bundled && bundled.img) return bundled.img;
  return `/assets/cards/${cid}.jpg`;
}

function buildCatalogMap(catalogInput) {
  const map = { ...CATALOG_MAP };
  if (Array.isArray(catalogInput)) {
    for (const c of catalogInput) {
      if (c && c.id != null) map[String(c.id)] = c;
    }
  }
  return map;
}

function enrichCard(cardLike, catalogMap, baseUrl) {
  const id = String((cardLike && cardLike.id) || '');
  const meta = (catalogMap && catalogMap[id]) || CATALOG_MAP[id] || {};
  const type = (cardLike && cardLike.type) || meta.type || '效果';
  return {
    ...(cardLike || {}),
    id,
    rarity: (cardLike && cardLike.rarity) || meta.rarity || 'N',
    type,
    img: (cardLike && cardLike.img) || getCardImageUrl(id, baseUrl),
    name: (cardLike && cardLike.name) || meta.name || `决斗卡 #${id}`,
    typeLine: (cardLike && cardLike.typeLine) || meta.typeLine || `[${type}]`,
    desc: (cardLike && cardLike.desc) || meta.desc || '暂无详细效果文本。',
    pdesc: (cardLike && cardLike.pdesc) || meta.pdesc || '',
    atkText: (cardLike && cardLike.atkText != null ? cardLike.atkText : meta.atkText) || '',
    darkTitle:
      cardLike && typeof cardLike.darkTitle === 'boolean'
        ? cardLike.darkTitle
        : Boolean(meta.darkTitle),
  };
}

function resolveCatalog(remoteManifestCards, baseUrl) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (Array.isArray(remoteManifestCards) && remoteManifestCards.length > 0 && cleanBase) {
    return remoteManifestCards.map((c) => ({
      ...c,
      id: String(c.id),
      rarity: c.rarity || 'N',
      type: c.type || '效果',
      img: `${cleanBase}/${c.id}.jpg`,
    }));
  }
  return BUNDLED_CARDS;
}

function pickRarity(isGuaranteeSlot, rng) {
  const r = typeof rng === 'function' ? rng() : Math.random();
  if (isGuaranteeSlot) {
    return r < 0.2 ? 'UR' : 'SR';
  }
  if (r < 0.06) return 'UR';
  if (r < 0.22) return 'SR';
  if (r < 0.55) return 'R';
  return 'N';
}

function drawPackCards(catalogInput, rng) {
  const catalog = Array.isArray(catalogInput) && catalogInput.length > 0 ? catalogInput : BUNDLED_CARDS;
  const catalogMap = buildCatalogMap(catalog);
  const buckets = { UR: [], SR: [], R: [], N: [] };
  for (const card of catalog) {
    const key = buckets[card.rarity] ? card.rarity : 'N';
    buckets[key].push(card);
  }

  const rand = typeof rng === 'function' ? rng : Math.random;
  const drawn = [];
  const countInPack = {};

  for (let slot = 0; slot < CARDS_PER_PACK; slot++) {
    const isGuaranteeSlot = slot === CARDS_PER_PACK - 1;
    const rarity = pickRarity(isGuaranteeSlot, rand);
    let pool = buckets[rarity];
    if (!pool || pool.length === 0) {
      pool = catalog;
    }

    let picked = null;
    for (let retry = 0; retry < 6; retry++) {
      const idx = Math.floor(Math.max(0, Math.min(0.9999999, rand())) * pool.length);
      const candidate = pool[idx];
      if ((countInPack[candidate.id] || 0) < 2 || pool.length <= 2) {
        picked = candidate;
        break;
      }
    }
    if (!picked) {
      picked = pool[Math.floor(Math.max(0, Math.min(0.9999999, rand())) * pool.length)];
    }

    countInPack[picked.id] = (countInPack[picked.id] || 0) + 1;
    drawn.push(enrichCard({ ...picked, rarity: picked.rarity || rarity }, catalogMap, ''));
  }

  return drawn;
}

function buyCardPackOnState(rawState, catalogInput, rng) {
  const next = normalizeState(JSON.parse(JSON.stringify(rawState)));
  if (next.coins < PACK_COST) {
    return {
      ok: false,
      reason: `金币不足，购买 1 包卡需要 ${PACK_COST} 金币（当前 ${next.coins} 金币）`,
      state: next,
    };
  }

  const nowIso = formatIsoBeijing();
  const drawn = drawPackCards(catalogInput, rng);
  const existingCollection = next.cardCollection || {};
  const seenInThisPack = {};

  const annotatedCards = drawn.map((card) => {
    const alreadyOwned = Boolean(existingCollection[card.id]) || Boolean(seenInThisPack[card.id]);
    seenInThisPack[card.id] = true;
    return {
      ...card,
      isNew: !alreadyOwned,
    };
  });

  const packId = `pack_${Date.now()}_${Math.floor(Math.random() * 1000000).toString(16)}`;
  const packRecord = {
    id: packId,
    cost: PACK_COST,
    cardCount: CARDS_PER_PACK,
    openedAt: nowIso,
    cards: annotatedCards.map((c) => ({
      id: c.id,
      rarity: c.rarity,
      type: c.type,
    })),
  };

  next.packHistory.unshift(packRecord);
  next.updatedAt = nowIso;

  const finalized = normalizeState(next);
  return {
    ok: true,
    pack: {
      ...packRecord,
      cards: annotatedCards,
    },
    state: finalized,
  };
}

module.exports = {
  PACK_COST,
  CARDS_PER_PACK,
  SOURCE_TOTAL_COUNT,
  RARITY_META,
  CATALOG_MAP,
  getBundledCatalog,
  getCardImageUrl,
  buildCatalogMap,
  enrichCard,
  resolveCatalog,
  drawPackCards,
  buyCardPackOnState,
};
