#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Export Yu-Gi-Oh! Duel Links textless HD card frames + separated Chinese card text.

Why separate art and text?
- `en-us/l/*.png` provides 512x512 HD card frames with BLANK name bars & BLANK effect boxes
  (no blurry baked-in text!).
- Official Chinese names, types, ATK/DEF, and full effect text come from `ygocdb_cards.json`
  and are stored as tiny UTF-8 text in `utils/card-catalog.js` (~35 KB for 120 cards),
  rendered natively with crisp vector fonts in WeChat Mini Program!
"""

import argparse
import concurrent.futures
import io
import json
import os
import random
import sys
import urllib.request
import zipfile
from PIL import Image

DEFAULT_SOURCE = r"E:\workplace\duel_links_cards"
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
YGOCDB_ZIP_URL = "https://ygocdb.com/api/v0/cards.zip"

ICONIC_UR_IDS = [
    4007,   # 青眼白龙
    4041,   # 黑魔导
    4027,   # 被封印的艾克佐迪亚
    4737,   # 纳祭魔
    7734,   # 星尘龙
    7735,   # 红莲魔龙
    9656,   # No.39 希望皇 霍普
    4842,   # 死者苏生
    4861,   # 融合
    4887,   # 神圣防护罩 -反射镜力-
    4064,   # 栗子球
    4335,   # 青眼究极龙
    10000,  # 宝石骑士·绿龙晶
]

DARK_TITLE_TYPES = {"超量", "连接", "魔法", "陷阱", "融合"}


def load_ygocdb_by_cid(source_root: str) -> dict[int, dict]:
    cache_path = os.path.join(source_root, "ygocdb_cards.json")
    if os.path.exists(cache_path):
        with open(cache_path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        return {int(k): v for k, v in raw.items() if str(k).isdigit()}

    print("[INFO] Downloading Chinese card metadata from ygocdb.com...", flush=True)
    req = urllib.request.Request(YGOCDB_ZIP_URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        zbytes = resp.read()
    with zipfile.ZipFile(io.BytesIO(zbytes)) as zf:
        raw = json.loads(zf.read(zf.namelist()[0]).decode("utf-8"))
    by_cid = {}
    for val in raw.values():
        if isinstance(val, dict) and val.get("cid"):
            by_cid[int(val["cid"])] = val
    with open(cache_path, "w", encoding="utf-8") as fh:
        json.dump(by_cid, fh, ensure_ascii=False)
    return by_cid


def classify_card_type_from_meta(meta: dict, img: Image.Image) -> str:
    types_str = str((meta.get("text") or {}).get("types") or "")
    if "[魔法" in types_str:
        return "魔法"
    if "[陷阱" in types_str:
        return "陷阱"
    if "连接" in types_str:
        return "连接"
    if "超量" in types_str:
        return "超量"
    if "同调" in types_str:
        return "同调"
    if "融合" in types_str:
        return "融合"
    if "仪式" in types_str:
        return "仪式"
    if "通常" in types_str:
        return "通常"
    if "效果" in types_str:
        return "效果"
    return classify_card_type_from_image(img)


def classify_card_type_from_image(img: Image.Image) -> str:
    rgb = img.convert("RGB")
    w, h = rgb.size
    samples = [
        rgb.getpixel((int(w * 0.08), int(h * 0.35))),
        rgb.getpixel((int(w * 0.92), int(h * 0.35))),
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
        return "仪式"
    if r > 110 and b > 115 and abs(r - b) < 45 and g < 115:
        return "融合"
    if r > 165 and g > 125 and b < 110:
        return "通常"
    return "效果"


def format_atk_def(meta: dict) -> str:
    data = meta.get("data") or {}
    card_type_mask = int(data.get("type") or 0)
    is_monster = bool(card_type_mask & 0x1)
    if not is_monster:
        return ""
    is_link = bool(card_type_mask & 0x4000000)
    atk_raw = data.get("atk")
    def_raw = data.get("def")
    atk_str = "?" if atk_raw == -2 else str(atk_raw if atk_raw is not None else 0)
    if is_link:
        level_val = int(data.get("level") or 0) & 0xFF
        return f"ATK/{atk_str}  LINK-{level_val}"
    def_str = "?" if def_raw == -2 else str(def_raw if def_raw is not None else 0)
    return f"ATK/{atk_str}  DEF/{def_str}"


def build_text_fields(cid: int, meta: dict | None, card_type: str) -> dict:
    if not meta:
        return {
            "name": f"决斗卡 #{cid}",
            "typeLine": f"[{card_type}]",
            "desc": "暂无详细效果文本。",
            "pdesc": "",
            "atkText": "",
            "darkTitle": card_type in DARK_TITLE_TYPES,
        }
    text_obj = meta.get("text") or {}
    name = str(meta.get("sc_name") or meta.get("cn_name") or meta.get("md_name") or f"决斗卡 #{cid}").strip()
    types_raw = str(text_obj.get("types") or f"[{card_type}]").replace("\r\n", "\n").strip()
    type_line = "  ".join(line.strip() for line in types_raw.split("\n") if line.strip())
    desc = str(text_obj.get("desc") or "").replace("\r\n", "\n").strip()
    pdesc = str(text_obj.get("pdesc") or "").replace("\r\n", "\n").strip()
    return {
        "name": name,
        "typeLine": type_line,
        "desc": desc,
        "pdesc": pdesc,
        "atkText": format_atk_def(meta),
        "darkTitle": card_type in DARK_TITLE_TYPES,
    }


def convert_card_image(args):
    cid, src_path, dst_path, width, height, quality, meta = args
    im = Image.open(src_path).convert("RGB")
    card_type = classify_card_type_from_meta(meta or {}, im)
    resized = im.resize((width, height), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    resized.save(dst_path, format="JPEG", quality=quality, optimize=True)
    return cid, card_type, os.path.getsize(dst_path)


def discover_source_ids(source_root: str, by_cid: dict[int, dict]):
    en_l_dir = os.path.join(source_root, "en-us", "l")
    zh_m_dir = os.path.join(source_root, "zh-cn", "m")
    mask_dir = os.path.join(source_root, "en-us", "mask")
    orr_dir = os.path.join(source_root, "orr", "en-us")

    art_dir = en_l_dir if os.path.isdir(en_l_dir) else zh_m_dir
    if not os.path.isdir(art_dir):
        raise FileNotFoundError(f"Missing en-us/l or zh-cn/m in {source_root}")

    all_ids = sorted(
        int(f[:-4])
        for f in os.listdir(art_dir)
        if f.endswith(".png") and f[:-4].isdigit()
    )
    mask_ids = {
        int(f[:-4])
        for f in os.listdir(mask_dir)
        if os.path.isdir(mask_dir) and f.endswith(".png") and f[:-4].isdigit()
    }
    orr_ids = {
        int(f.split("_")[0])
        for f in os.listdir(orr_dir)
        if os.path.isdir(orr_dir) and f.split("_")[0].isdigit()
    }
    # Prefer IDs that have complete Chinese metadata in ygocdb_cards.json
    rich_ids = [cid for cid in all_ids if cid in by_cid]
    return art_dir, all_ids, rich_ids, mask_ids, orr_ids


def pick_curated_bundle(eligible_ids, mask_ids, orr_ids, total_count=120, seed=20261214):
    rng = random.Random(seed)
    eligible_set = set(eligible_ids)
    chosen = []
    used = set()

    def add_card(cid, rarity):
        if cid in eligible_set and cid not in used:
            chosen.append((cid, rarity))
            used.add(cid)
            return True
        return False

    ur_target = min(18, total_count)
    for cid in ICONIC_UR_IDS:
        if len(chosen) < ur_target:
            add_card(cid, "UR")
    orr_candidates = sorted((orr_ids & eligible_set) - used)
    rng.shuffle(orr_candidates)
    for cid in orr_candidates:
        if len(chosen) < ur_target:
            add_card(cid, "UR")
    mask_candidates = sorted((mask_ids & eligible_set) - used)
    rng.shuffle(mask_candidates)
    for cid in mask_candidates:
        if len(chosen) < ur_target:
            add_card(cid, "UR")

    sr_target = ur_target + min(28, max(0, total_count - ur_target))
    for cid in mask_candidates:
        if len(chosen) < sr_target:
            add_card(cid, "SR")

    remaining = [cid for cid in eligible_ids if cid not in used]
    rng.shuffle(remaining)
    r_target = sr_target + min(34, max(0, total_count - sr_target))
    for cid in remaining:
        if len(chosen) < r_target:
            add_card(cid, "R")
        elif len(chosen) < total_count:
            add_card(cid, "N")
        else:
            break

    return chosen


def write_catalog_js(out_js_path: str, entries: list[dict], total_source_count: int):
    lines = [
        "// Auto-generated by scripts/export_card_pool.py (textless HD art + separated crisp Chinese text)",
        f"const SOURCE_TOTAL_COUNT = {total_source_count};",
        "const BUNDLED_CARDS = " + json.dumps(entries, ensure_ascii=False, separators=(",", ":")) + ";",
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
    by_cid = load_ygocdb_by_cid(args.source)
    art_dir, all_ids, rich_ids, mask_ids, orr_ids = discover_source_ids(args.source, by_cid)
    selected = pick_curated_bundle(rich_ids, mask_ids, orr_ids, total_count=args.count, seed=args.seed)

    out_img_dir = os.path.join(PROJECT_ROOT, "assets", "cards")
    os.makedirs(out_img_dir, exist_ok=True)
    for fn in os.listdir(out_img_dir):
        if fn.endswith(".jpg"):
            os.remove(os.path.join(out_img_dir, fn))

    rarity_by_id = {}
    tasks = []
    for cid, rarity in selected:
        rarity_by_id[cid] = rarity
        tasks.append((
            cid,
            os.path.join(art_dir, f"{cid}.png"),
            os.path.join(out_img_dir, f"{cid}.jpg"),
            args.width,
            args.height,
            args.quality,
            by_cid.get(cid),
        ))

    entries = []
    total_bytes = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for cid, card_type, size_bytes in ex.map(convert_card_image, tasks):
            total_bytes += size_bytes
            text_fields = build_text_fields(cid, by_cid.get(cid), card_type)
            entries.append({
                "id": str(cid),
                "rarity": rarity_by_id[cid],
                "type": card_type,
                "img": f"/assets/cards/{cid}.jpg",
                **text_fields,
            })

    rarity_order = {"UR": 0, "SR": 1, "R": 2, "N": 3}
    entries.sort(key=lambda item: (rarity_order.get(item["rarity"], 9), int(item["id"])))

    catalog_js = os.path.join(PROJECT_ROOT, "utils", "card-catalog.js")
    write_catalog_js(catalog_js, entries, len(all_ids))
    catalog_kb = os.path.getsize(catalog_js) / 1024

    counts = {r: sum(1 for e in entries if e["rarity"] == r) for r in ("UR", "SR", "R", "N")}
    print(f"[OK] Exported {len(entries)} textless HD cards ({total_bytes / 1024:.1f} KB, {total_bytes / (1024 * 1024):.2f} MB)")
    print(f"     Text catalog size: {catalog_kb:.1f} KB | 100% Chinese text matched")
    print(f"     Rarity split: {counts}")


def export_full(args):
    by_cid = load_ygocdb_by_cid(args.source)
    art_dir, all_ids, _, mask_ids, orr_ids = discover_source_ids(args.source, by_cid)
    out_dir = os.path.abspath(args.out or os.path.join(PROJECT_ROOT, "dist_cards"))
    os.makedirs(out_dir, exist_ok=True)

    iconic_set = set(ICONIC_UR_IDS)
    rarity_by_id = {}
    tasks = []
    for cid in all_ids:
        if cid in iconic_set or cid in orr_ids:
            rarity = "UR"
        elif cid in mask_ids:
            rarity = "SR"
        elif cid % 3 == 0:
            rarity = "R"
        else:
            rarity = "N"
        rarity_by_id[cid] = rarity
        tasks.append((
            cid,
            os.path.join(art_dir, f"{cid}.png"),
            os.path.join(out_dir, f"{cid}.jpg"),
            args.width,
            args.height,
            args.quality,
            by_cid.get(cid),
        ))

    manifest = []
    total_bytes = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=os.cpu_count() or 8) as ex:
        for idx, (cid, card_type, size_bytes) in enumerate(ex.map(convert_card_image, tasks), start=1):
            total_bytes += size_bytes
            text_fields = build_text_fields(cid, by_cid.get(cid), card_type)
            manifest.append({
                "id": str(cid),
                "rarity": rarity_by_id[cid],
                "type": card_type,
                **text_fields,
            })
            if idx % 1000 == 0 or idx == len(tasks):
                print(f"  [{idx}/{len(tasks)}] {total_bytes / (1024 * 1024):.1f} MB", flush=True)

    manifest_path = os.path.join(out_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump({"total": len(manifest), "cards": manifest}, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"[OK] Exported ALL {len(manifest)} cards to {out_dir} ({total_bytes / (1024 * 1024):.1f} MB)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Export Duel Links textless HD art + Chinese text catalog.")
    parser.add_argument("--source", default=DEFAULT_SOURCE)
    parser.add_argument("--mode", choices=("bundle", "full"), default="bundle")
    parser.add_argument("--count", type=int, default=120)
    parser.add_argument("--width", type=int, default=200)
    parser.add_argument("--height", type=int, default=292)
    parser.add_argument("--quality", type=int, default=65)
    parser.add_argument("--seed", type=int, default=20261214)
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    if args.mode == "bundle":
        export_bundle(args)
    else:
        export_full(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
