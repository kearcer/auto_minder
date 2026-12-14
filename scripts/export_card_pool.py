#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Export Yu-Gi-Oh! Duel Links cards from E:\\workplace\\duel_links_cards for Auto Minder.

Modes:
  --mode bundle (default):
      Exports a curated 120-card set (UR/SR/R/N balanced, aspect-corrected 180x262 JPEG,
      ~1.3 MB total) directly into `assets/cards/` and generates `utils/card-catalog.js`
      so the WeChat Mini Program works 100% offline within the 2 MB package limit.

  --mode full:
      Exports ALL 12,677 Chinese cards from `zh-cn/m` into `dist_cards/` (200x292 JPEG)
      plus `dist_cards/manifest.json` for optional external CDN / static hosting.
"""

import argparse
import concurrent.futures
import json
import os
import random
import sys
from PIL import Image

DEFAULT_SOURCE = r"E:\workplace\duel_links_cards"
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Iconic Yu-Gi-Oh! Duel Links CIDs prioritized into UR/SR slots when present
ICONIC_UR_IDS = [
    4007,  # 青眼白龙
    4041,  # 黑魔导
    4027,  # 封印的艾克佐迪亚
    4737,  # 纳祭魔
    7734,  # 星尘龙
    7735,  # 红莲魔龙
    9656,  # No.39 希望皇 霍普
    4842,  # 死者苏生
    4861,  # 融合
    4887,  # 圣防护罩-反射镜力-
    4064,  # 栗子球
    4335,  # 青眼究极龙
    10000, # 宝石骑士·绿龙晶
]


def classify_card_type(img: Image.Image) -> str:
    """Classify Yu-Gi-Oh! card frame type by sampling border RGB pixels."""
    rgb = img.convert("RGB")
    w, h = rgb.size
    samples = [
        rgb.getpixel((int(w * 0.08), int(h * 0.35))),
        rgb.getpixel((int(w * 0.92), int(h * 0.35))),
        rgb.getpixel((int(w * 0.08), int(h * 0.62))),
        rgb.getpixel((int(w * 0.92), int(h * 0.62))),
    ]
    r = sum(p[0] for p in samples) / len(samples)
    g = sum(p[1] for p in samples) / len(samples)
    b = sum(p[2] for p in samples) / len(samples)

    if r < 65 and g < 65 and b < 75:
        return "超量"
    if r > 185 and g > 185 and b > 180:
        return "同调"
    if g > r + 15 and g > 105:
        return "魔法"
    if r > 135 and b > 95 and g < 110:
        return "陷阱"
    if b > r + 25 and b > g + 15:
        return "仪式/连接"
    if r > 110 and b > 115 and abs(r - b) < 45 and g < 115:
        return "融合"
    if r > 165 and g > 125 and b < 110:
        return "通常"
    return "效果"


def convert_card_image(args):
    src_path, dst_path, width, height, quality = args
    im = Image.open(src_path).convert("RGB")
    card_type = classify_card_type(im)
    resized = im.resize((width, height), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    resized.save(dst_path, format="JPEG", quality=quality, optimize=True)
    return os.path.basename(dst_path), card_type, os.path.getsize(dst_path)


def discover_source_ids(source_root: str):
    zh_m_dir = os.path.join(source_root, "zh-cn", "m")
    mask_dir = os.path.join(source_root, "en-us", "mask")
    orr_dir = os.path.join(source_root, "orr", "en-us")

    if not os.path.isdir(zh_m_dir):
        raise FileNotFoundError(f"Missing zh-cn/m directory in {source_root}")

    all_ids = sorted(
        int(f[:-4])
        for f in os.listdir(zh_m_dir)
        if f.endswith(".png") and f[:-4].isdigit()
    )
    mask_ids = set()
    if os.path.isdir(mask_dir):
        mask_ids = {
            int(f[:-4])
            for f in os.listdir(mask_dir)
            if f.endswith(".png") and f[:-4].isdigit()
        }
    orr_ids = set()
    if os.path.isdir(orr_dir):
        orr_ids = {
            int(f.split("_")[0])
            for f in os.listdir(orr_dir)
            if f.split("_")[0].isdigit()
        }
    return zh_m_dir, all_ids, mask_ids, orr_ids


def pick_curated_bundle(all_ids, mask_ids, orr_ids, total_count=120, seed=20261214):
    rng = random.Random(seed)
    all_set = set(all_ids)
    chosen = []
    used = set()

    def add_card(cid, rarity):
        if cid in all_set and cid not in used:
            chosen.append((cid, rarity))
            used.add(cid)
            return True
        return False

    # 1. UR slots (18 cards): iconic classics + ORR foil cards + masked cards
    ur_target = min(18, total_count)
    for cid in ICONIC_UR_IDS:
        if len(chosen) < ur_target:
            add_card(cid, "UR")
    orr_candidates = sorted((orr_ids & all_set) - used)
    rng.shuffle(orr_candidates)
    for cid in orr_candidates:
        if len(chosen) < ur_target:
            add_card(cid, "UR")
    mask_candidates = sorted((mask_ids & all_set) - used)
    rng.shuffle(mask_candidates)
    for cid in mask_candidates:
        if len(chosen) < ur_target:
            add_card(cid, "UR")

    # 2. SR slots (28 cards): foil-masked cards across eras
    sr_target = ur_target + min(28, max(0, total_count - ur_target))
    for cid in mask_candidates:
        if len(chosen) < sr_target:
            add_card(cid, "SR")

    # 3. R slots (34 cards) & N slots (remaining): evenly sampled across all IDs
    remaining_pool = [cid for cid in all_ids if cid not in used]
    rng.shuffle(remaining_pool)
    r_target = sr_target + min(34, max(0, total_count - sr_target))
    for cid in remaining_pool:
        if len(chosen) < r_target:
            add_card(cid, "R")
        elif len(chosen) < total_count:
            add_card(cid, "N")
        else:
            break

    return chosen


def write_catalog_js(out_js_path: str, entries: list[dict], total_source_count: int):
    lines = [
        "// Auto-generated by scripts/export_card_pool.py from E:\\workplace\\duel_links_cards",
        f"const SOURCE_TOTAL_COUNT = {total_source_count};",
        "const BUNDLED_CARDS = " + json.dumps(entries, ensure_ascii=False, indent=2) + ";",
        "",
        "module.exports = {",
        "  SOURCE_TOTAL_COUNT,",
        "  BUNDLED_CARDS,",
        "};",
        "",
    ]
    with open(out_js_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def export_bundle(args):
    zh_m_dir, all_ids, mask_ids, orr_ids = discover_source_ids(args.source)
    selected = pick_curated_bundle(all_ids, mask_ids, orr_ids, total_count=args.count, seed=args.seed)

    out_img_dir = os.path.join(PROJECT_ROOT, "assets", "cards")
    os.makedirs(out_img_dir, exist_ok=True)
    # Clean old bundled card jpgs to keep size predictable
    for fn in os.listdir(out_img_dir):
        if fn.endswith(".jpg"):
            os.remove(os.path.join(out_img_dir, fn))

    tasks = []
    rarity_by_id = {}
    for cid, rarity in selected:
        rarity_by_id[str(cid)] = rarity
        src_path = os.path.join(zh_m_dir, f"{cid}.png")
        dst_path = os.path.join(out_img_dir, f"{cid}.jpg")
        tasks.append((src_path, dst_path, args.width, args.height, args.quality))

    entries = []
    total_bytes = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for fname, card_type, size_bytes in ex.map(convert_card_image, tasks):
            cid = fname[:-4]
            total_bytes += size_bytes
            entries.append({
                "id": cid,
                "rarity": rarity_by_id[cid],
                "type": card_type,
                "img": f"/assets/cards/{cid}.jpg",
            })

    rarity_order = {"UR": 0, "SR": 1, "R": 2, "N": 3}
    entries.sort(key=lambda item: (rarity_order.get(item["rarity"], 9), int(item["id"])))

    catalog_js = os.path.join(PROJECT_ROOT, "utils", "card-catalog.js")
    write_catalog_js(catalog_js, entries, len(all_ids))

    counts = {r: sum(1 for e in entries if e["rarity"] == r) for r in ("UR", "SR", "R", "N")}
    print(f"[OK] Exported {len(entries)} bundled cards ({total_bytes / 1024:.1f} KB, {total_bytes / (1024 * 1024):.2f} MB)")
    print(f"     Rarity split: {counts}")
    print(f"     Catalog written: {catalog_js}")


def export_full(args):
    zh_m_dir, all_ids, mask_ids, orr_ids = discover_source_ids(args.source)
    out_dir = os.path.abspath(args.out or os.path.join(PROJECT_ROOT, "dist_cards"))
    os.makedirs(out_dir, exist_ok=True)

    tasks = []
    rarity_by_id = {}
    iconic_set = set(ICONIC_UR_IDS)
    for cid in all_ids:
        if cid in iconic_set or cid in orr_ids:
            rarity = "UR"
        elif cid in mask_ids:
            rarity = "SR"
        elif cid % 3 == 0:
            rarity = "R"
        else:
            rarity = "N"
        rarity_by_id[str(cid)] = rarity
        tasks.append((
            os.path.join(zh_m_dir, f"{cid}.png"),
            os.path.join(out_dir, f"{cid}.jpg"),
            args.width,
            args.height,
            args.quality,
        ))

    manifest = []
    total_bytes = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=os.cpu_count() or 8) as ex:
        for idx, (fname, card_type, size_bytes) in enumerate(ex.map(convert_card_image, tasks), start=1):
            cid = fname[:-4]
            total_bytes += size_bytes
            manifest.append({"id": cid, "rarity": rarity_by_id[cid], "type": card_type})
            if idx % 1000 == 0 or idx == len(tasks):
                print(f"  [{idx}/{len(tasks)}] {total_bytes / (1024 * 1024):.1f} MB", flush=True)

    manifest_path = os.path.join(out_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump({"total": len(manifest), "cards": manifest}, fh, ensure_ascii=False)
    print(f"[OK] Exported ALL {len(manifest)} cards to {out_dir} ({total_bytes / (1024 * 1024):.1f} MB)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Export Duel Links card assets for Auto Minder.")
    parser.add_argument("--source", default=DEFAULT_SOURCE)
    parser.add_argument("--mode", choices=("bundle", "full"), default="bundle")
    parser.add_argument("--count", type=int, default=120, help="Card count for bundle mode")
    parser.add_argument("--width", type=int, default=180)
    parser.add_argument("--height", type=int, default=262)
    parser.add_argument("--quality", type=int, default=70)
    parser.add_argument("--seed", type=int, default=20261214)
    parser.add_argument("--out", default="", help="Output directory for full mode")
    args = parser.parse_args()

    if args.mode == "bundle":
        export_bundle(args)
    else:
        export_full(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
