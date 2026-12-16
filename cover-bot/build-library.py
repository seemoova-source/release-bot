#!/usr/bin/env python3
"""يبني library.json من بيانات موقعي المكتبة نفسهم (مش أرقام مكتوبة بإيدنا).

المصادر:
  - siraj-web/data/index.json        ← الـ١١ رواية الطويلة وعناوين فصولها
  - siraj-web/data/n/NN.json         ← عدد فصول كل رواية (للتأكد)
  - seven-chapters/data/novels.json  ← الـ١٠٥ قصة قصيرة وأنواعها وفصولها
  - seven-chapters/covers            ← عدد الأغلفة (أمامي/خلفي)

  python3 build-library.py --out library.json
"""
from __future__ import annotations

import argparse
import json
import urllib.request

SI = "https://raw.githubusercontent.com/seemoova-source/siraj-web/main/"
SC = "https://raw.githubusercontent.com/seemoova-source/seven-chapters/main/"
SI_NOVELS = 11


def get_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "cover-bot-build/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def cover_paths() -> set[str]:
    url = ("https://api.github.com/repos/seemoova-source/seven-chapters/"
           "git/trees/HEAD?recursive=1")
    try:
        tree = get_json(url).get("tree", [])
    except Exception as e:  # noqa: BLE001
        print(f"[covers] مش عارف أجيب لستة الأغلفة ({e})")
        return set()
    return {t["path"] for t in tree
            if t["path"].startswith("covers/") and t["path"].count("/") == 1}


def count_covers(slugs: list[str], paths: set[str]) -> dict:
    """الغلاف محسوب لو موجود بأي امتداد (png أو webp)."""
    if not paths:
        return {"front": 0, "back": 0}
    names = {p.rsplit("/", 1)[-1].rsplit(".", 1)[0] for p in paths}
    front = sum(1 for s in slugs if f"{s}-front" in names)
    back = sum(1 for s in slugs if f"{s}-back" in names)
    return {"front": front, "back": back}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="library.json")
    args = ap.parse_args()

    index = get_json(SI + "data/index.json")
    works = []
    novel_chapters = 0

    for nov in index:
        nid = int(nov["id"])
        ref = f"data/n/{nid:02d}.json"
        data = get_json(SI + ref)
        chs = data.get("chapters") or []
        if len(chs) != len(nov.get("chapters") or []):
            print(f"[تنبيه] {nov['title']}: الفهرس فيه {len(nov.get('chapters') or [])} "
                  f"وفصول النص {len(chs)}")
        chapters = [{"n": i + 1, "title": c.get("t") or f"الفصل {i + 1}", "ref": f"{ref}#{i}"}
                    for i, c in enumerate(chs)]
        novel_chapters += len(chapters)
        works.append({
            "kind": "novel", "slug": f"n{nid:02d}", "title": nov["title"],
            "sub": nov.get("sub") or "", "genre": "",
            "site": "https://seemoova-source.github.io/siraj-web/reading/",
            "chapters": chapters,
        })

    sc = get_json(SC + "data/novels.json")
    stories = sorted(sc["novels"], key=lambda x: x.get("order") or 0)
    story_chapters = 0
    genres = set()
    for st in stories:
        if st.get("genre"):
            genres.add(st["genre"])
        chs = [{"n": i + 1, "label": c.get("label") or "",
                "title": (c.get("title") or f"الفصل {i + 1}"),
                "ref": c["file"].replace("data/", "", 1)}
               for i, c in enumerate(st.get("chapters") or [])]
        story_chapters += len(chs)
        works.append({
            "kind": "story", "slug": st["slug"], "title": st["title"],
            "sub": "", "genre": st.get("genre") or "",
            "site": f"https://seemoova-source.github.io/seven-chapters/n/{st['slug']}.html",
            "chapters": chs,
        })

    covers = count_covers([st["slug"] for st in stories], cover_paths())
    lib = {
        "built": "2026-12-16",
        "sources": {
            "novels": SI + "data/index.json + data/n/*.json",
            "stories": SC + "data/novels.json + data/texts/",
            "covers": "seven-chapters/covers",
        },
        "stats": {
            "novels": len(index),
            "stories": len(stories),
            "works": len(index) + len(stories),
            "chapters": novel_chapters + story_chapters,
            "novel_chapters": novel_chapters,
            "story_chapters": story_chapters,
            "genres": len(genres),
            "covers": covers["front"] + covers["back"],
            "covers_front": covers["front"],
            "covers_back": covers["back"],
        },
        "order": ["story", "novel"],  # ترتيب «فصل النهاردة»: القصص الجديدة الأول
        "works": works,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(lib, fh, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps(lib["stats"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
