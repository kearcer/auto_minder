#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Export HD textless Yu-Gi-Oh! Duel Links cards + Chinese text catalog & launcher icon for Android APK.

Usage:
  python scripts/export_android_cards.py --count 0       # Export ALL 10,809 matched Chinese cards (WebP ~90 MB)
  python scripts/export_android_cards.py --count 2000    # Export 2,000 curated cards
"""

import argparse
import concurrent.futures
import json
import os
import random
import sys
import time
from PIL import Image, ImageDraw

DEFAULT_SOURCE = r"E:\workplace\duel_links_cards"
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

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


def load_ygocdb(source_root: str) -> dict[int, dict]:
    cache_path = os.path.join(source_root, "ygocdb_cards.json")
    if not os.path.exists(cache_path):
        raise FileNotFoundError(f"Missing {cache_path}; run card metadata download first.")
    with open(cache_path, "r", encoding="utf-8") as fh:
        raw = json.load(fh)
    return {int(k): v for k, v in raw.items() if str(k).isdigit()}


def classify_type(meta: dict) -> str:
    types_str = str((meta.get("text") or {}).get("types") or "")
    for key, label in (
        ("[魔法", "魔法"),
        ("[陷阱", "陷阱"),
        ("连接", "连接"),
        ("超量", "超量"),
        ("同调", "同调"),
        ("融合", "融合"),
        ("仪式", "仪式"),
        ("通常", "通常"),
        ("效果", "效果"),
    ):
        if key in types_str:
            return label
    return "效果"


def format_atk_def(meta: dict) -> str:
    data = meta.get("data") or {}
    mask = int(data.get("type") or 0)
    if not (mask & 0x1):
        return ""
    is_link = bool(mask & 0x4000000)
    atk_raw = data.get("atk")
    def_raw = data.get("def")
    atk_str = "?" if atk_raw == -2 else str(atk_raw if atk_raw is not None else 0)
    if is_link:
        link_val = int(data.get("level") or 0) & 0xFF
        return f"ATK/{atk_str}  LINK-{link_val}"
    def_str = "?" if def_raw == -2 else str(def_raw if def_raw is not None else 0)
    return f"ATK/{atk_str}  DEF/{def_str}"


def build_entry(cid: int, rarity: str, meta: dict) -> dict:
    card_type = classify_type(meta)
    text_obj = meta.get("text") or {}
    name = str(meta.get("sc_name") or meta.get("cn_name") or meta.get("md_name") or f"决斗卡 #{cid}").strip()
    types_raw = str(text_obj.get("types") or f"[{card_type}]").replace("\r\n", "\n").strip()
    type_line = "  ".join(line.strip() for line in types_raw.split("\n") if line.strip())
    desc = str(text_obj.get("desc") or "").replace("\r\n", "\n").strip()
    pdesc = str(text_obj.get("pdesc") or "").replace("\r\n", "\n").strip()
    entry = {
        "id": str(cid),
        "r": rarity,
        "t": card_type,
        "n": name,
        "tl": type_line,
        "d": desc,
    }
    if pdesc:
        entry["p"] = pdesc
    atk = format_atk_def(meta)
    if atk:
        entry["a"] = atk
    if card_type in DARK_TITLE_TYPES:
        entry["dt"] = 1
    return entry


def convert_one(args):
    cid, src_path, dst_path, width, height, quality, fmt = args
    im = Image.open(src_path).convert("RGB")
    resized = im.resize((width, height), Image.Resampling.LANCZOS)
    if fmt == "webp":
        resized.save(dst_path, format="WEBP", quality=quality, method=3)
    else:
        resized.save(dst_path, format="JPEG", quality=quality, optimize=True)
    return cid, os.path.getsize(dst_path)


def generate_launcher_icon(out_path: str):
    if os.path.exists(out_path):
        return
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    size = 192
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for y in range(size):
        t = y / float(size - 1)
        r = int(245 * (1 - t) + 194 * t)
        g = int(158 * (1 - t) + 65 * t)
        b = int(11 * (1 - t) + 12 * t)
        draw.line([(0, y), (size, y)], fill=(r, g, b, 255))

    mask = Image.new("L", (size, size), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([8, 8, size - 8, size - 8], radius=42, fill=255)
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bg.paste(img, (0, 0), mask)
    draw = ImageDraw.Draw(bg)
    draw.rounded_rectangle([12, 12, size - 12, size - 12], radius=38, outline=(254, 243, 199, 180), width=4)
    draw.rounded_rectangle([40, 82, 152, 148], radius=14, fill=(120, 53, 15, 255), outline=(254, 243, 199, 255), width=5)
    draw.rounded_rectangle([36, 56, 156, 94], radius=16, fill=(146, 64, 14, 255), outline=(254, 243, 199, 255), width=5)
    draw.rectangle([62, 58, 72, 146], fill=(251, 191, 36, 255))
    draw.rectangle([120, 58, 130, 146], fill=(251, 191, 36, 255))
    draw.rounded_rectangle([84, 80, 108, 110], radius=8, fill=(254, 243, 199, 255), outline=(120, 53, 15, 255), width=3)
    draw.ellipse([91, 89, 101, 99], fill=(120, 53, 15, 255))
    for cx, cy, rad in [(52, 36, 5), (96, 28, 7), (140, 36, 5)]:
        draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=(254, 243, 199, 245))
    bg.save(out_path, format="PNG")


def main() -> int:
    parser = argparse.ArgumentParser(description="Export Duel Links cards for Android APK.")
    parser.add_argument("--source", default=DEFAULT_SOURCE)
    parser.add_argument("--count", type=int, default=0, help="Card count (0 = ALL matched cards)")
    parser.add_argument("--format", choices=("webp", "jpg"), default="webp")
    parser.add_argument("--width", type=int, default=180)
    parser.add_argument("--height", type=int, default=262)
    parser.add_argument("--quality", type=int, default=68)
    parser.add_argument("--seed", type=int, default=20261216)
    args = parser.parse_args()

    t0 = time.time()
    by_cid = load_ygocdb(args.source)
    en_l_dir = os.path.join(args.source, "en-us", "l")
    mask_dir = os.path.join(args.source, "en-us", "mask")
    orr_dir = os.path.join(args.source, "orr", "en-us")

    all_art_ids = sorted(
        int(f[:-4]) for f in os.listdir(en_l_dir) if f.endswith(".png") and f[:-4].isdigit()
    )
    eligible = [cid for cid in all_art_ids if cid in by_cid]
    eligible_set = set(eligible)
    mask_ids = {
        int(f[:-4]) for f in os.listdir(mask_dir)
        if os.path.isdir(mask_dir) and f.endswith(".png") and f[:-4].isdigit()
    }
    orr_ids = {
        int(f.split("_")[0]) for f in os.listdir(orr_dir)
        if os.path.isdir(orr_dir) and f.split("_")[0].isdigit()
    }

    target_count = len(eligible) if args.count <= 0 else min(args.count, len(eligible))
    rng = random.Random(args.seed)

    selected = []
    used = set()

    def add(cid, rarity):
        if cid in eligible_set and cid not in used:
            selected.append((cid, rarity))
            used.add(cid)

    ur_cap = max(18, int(target_count * 0.08))
    sr_cap = max(28, int(target_count * 0.20))
    r_cap = max(34, int(target_count * 0.32))

    for cid in ICONIC_UR_IDS:
        if len(selected) < ur_cap:
            add(cid, "UR")
    orr_list = sorted((orr_ids & eligible_set) - used)
    rng.shuffle(orr_list)
    for cid in orr_list:
        if len(selected) < ur_cap:
            add(cid, "UR")
    mask_list = sorted((mask_ids & eligible_set) - used)
    rng.shuffle(mask_list)
    for cid in mask_list:
        if len(selected) < ur_cap:
            add(cid, "UR")
    for cid in mask_list:
        if len(selected) < ur_cap + sr_cap:
            add(cid, "SR")

    rest = [cid for cid in eligible if cid not in used]
    rng.shuffle(rest)
    for cid in rest:
        if len(selected) < ur_cap + sr_cap + r_cap:
            add(cid, "R")
        elif len(selected) < target_count:
            add(cid, "N")
        else:
            break

    out_dir = os.path.join(PROJECT_ROOT, "assets", "cards")
    os.makedirs(out_dir, exist_ok=True)
    for fn in os.listdir(out_dir):
        if fn.endswith(".jpg") or fn.endswith(".webp"):
            os.remove(os.path.join(out_dir, fn))

    ext = args.format
    rarity_by_id = {cid: r for cid, r in selected}
    tasks = [
        (cid, os.path.join(en_l_dir, f"{cid}.png"), os.path.join(out_dir, f"{cid}.{ext}"), args.width, args.height, args.quality, ext)
        for cid, _ in selected
    ]

    total_bytes = 0
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=os.cpu_count() or 8) as ex:
        for cid, sz in ex.map(convert_one, tasks):
            total_bytes += sz
            done += 1
            if done % 2000 == 0 or done == len(tasks):
                print(f"  [{done}/{len(tasks)}] {total_bytes / (1024 * 1024):.1f} MB ({time.time() - t0:.1f}s)", flush=True)

    rarity_order = {"UR": 0, "SR": 1, "R": 2, "N": 3}
    entries = [build_entry(cid, rarity_by_id[cid], by_cid[cid]) for cid, _ in selected]
    entries.sort(key=lambda e: (rarity_order.get(e["r"], 9), int(e["id"])))

    catalog_path = os.path.join(out_dir, "catalog.json")
    with open(catalog_path, "w", encoding="utf-8") as fh:
        json.dump(
            {"sourceTotal": len(all_art_ids), "count": len(entries), "ext": ext, "cards": entries},
            fh,
            ensure_ascii=False,
            separators=(",", ":"),
        )

    icon_path = os.path.join(PROJECT_ROOT, "res", "mipmap-xxxhdpi", "ic_launcher.png")
    generate_launcher_icon(icon_path)

    counts = {r: sum(1 for e in entries if e["r"] == r) for r in ("UR", "SR", "R", "N")}
    cat_mb = os.path.getsize(catalog_path) / (1024 * 1024)
    print(f"[OK] Exported ALL {len(entries)} HD {ext.upper()} cards ({total_bytes / (1024 * 1024):.2f} MB) + catalog.json ({cat_mb:.2f} MB) in {time.time() - t0:.1f}s")
    print(f"     Rarity split: {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
