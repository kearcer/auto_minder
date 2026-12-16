#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pack assets/cards/* into dist/cards-bundle.zip for one-time upload to GitHub Release tag `cards-v1`."""

import os
import time
import zipfile

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CARDS_DIR = os.path.join(PROJECT_ROOT, "assets", "cards")
OUT_ZIP = os.path.join(PROJECT_ROOT, "dist", "cards-bundle.zip")


def main():
    t0 = time.time()
    os.makedirs(os.path.dirname(OUT_ZIP), exist_ok=True)
    files = sorted(os.listdir(CARDS_DIR))
    with zipfile.ZipFile(OUT_ZIP, "w") as zf:
        for fn in files:
            fp = os.path.join(CARDS_DIR, fn)
            if not os.path.isfile(fp):
                continue
            # WebP images are already compressed -> ZIP_STORED; JSON compresses well -> ZIP_DEFLATED
            comp = zipfile.ZIP_DEFLATED if fn.endswith(".json") else zipfile.ZIP_STORED
            zf.write(fp, fn, compress_type=comp)
    mb = os.path.getsize(OUT_ZIP) / (1024 * 1024)
    print(f"[OK] Packed {len(files)} files into {OUT_ZIP} ({mb:.2f} MB) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
