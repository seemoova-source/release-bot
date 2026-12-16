#!/usr/bin/env python3
"""يحفظ نتيجة الدورة في الريبو من غير تعارض لو فيه دورة تانية شغالة في نفس الوقت.

الفكرة: بدل ما نعمل rebase على ملفات بتتكتب من ناحيتين (السجل والحالة والطابور)،
بنرجّع الريبو لآخر نسخة على origin وبعدها نضيف سطور الدورة دي فوق السجل،
وندمج الحالة (أكبر offset) والطابور (اتحاد) وصور الأغلفة الجديدة.

  python3 save.py --log-before 12345
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LOG = os.path.join(HERE, "cover-requests.jsonl")
STATE = os.path.join(HERE, "state.json")
QUEUE = os.path.join(HERE, "queue.json")


def sh(cmd: str, check: bool = True) -> tuple[int, str]:
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, cwd=ROOT)
    if check and r.returncode != 0:
        raise RuntimeError(f"{cmd}\n{r.stdout}\n{r.stderr}")
    return r.returncode, (r.stdout + r.stderr)


def rows(text: str) -> list[dict]:
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except Exception:  # noqa: BLE001
            pass
    return out


def read(path: str, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return default


def write_json(path: str, obj):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)


def qkey(item: dict):
    return (item.get("chat_id"), item.get("title"), (item.get("req") or {}).get("date"))


def merge_queue(a: list, b: list) -> list:
    merged: dict = {}
    for item in list(a) + list(b):
        if not isinstance(item, dict):
            continue
        k = qkey(item)
        cur = merged.get(k)
        if cur is None:
            merged[k] = item
            continue
        # نحتفظ باللي عنده محاولات أكتر وصورة موجودة
        best = cur
        if int(item.get("attempts", 0)) > int(cur.get("attempts", 0)):
            best = {**cur, **item}
        if item.get("image") and not best.get("image"):
            best = {**best, "image": item["image"], "how": item.get("how")}
        merged[k] = best
    return list(merged.values())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--log-before", type=int, default=0,
                    help="حجم ملف السجل بالبايت قبل ما البوت يشتغل في الدورة دي")
    ap.add_argument("--message", default="")
    args = ap.parse_args()

    # ١) اللي الدورة دي أنتجته (قبل ما نلمس الريبو)
    new_rows = []
    try:
        with open(LOG, "rb") as fh:
            raw = fh.read()
        new_rows = rows(raw[args.log_before:].decode("utf-8", "replace"))
    except FileNotFoundError:
        pass
    local_state = read(STATE, {"offset": 0})
    local_queue = read(QUEUE, [])

    for attempt in range(3):
        sh("git fetch -q origin main")
        sh("git reset --hard -q FETCH_HEAD")

        # ٢) السجل: نضيف سطور الدورة دي من غير تكرار
        have = rows(open(LOG, encoding="utf-8").read()) if os.path.exists(LOG) else []
        seen = {(r.get("update_id"), r.get("status"), r.get("ts")) for r in have}
        fresh = [r for r in new_rows if (r.get("update_id"), r.get("status"), r.get("ts")) not in seen]
        if fresh:
            with open(LOG, "a", encoding="utf-8") as fh:
                for r in fresh:
                    fh.write(json.dumps(r, ensure_ascii=False) + "\n")

        # ٣) الحالة: أكبر offset + فصل النهاردة + طلبات الغلاف المفتوحة
        repo_state = read(STATE, {"offset": 0})
        merged = dict(repo_state)
        merged["offset"] = max(int(repo_state.get("offset", 0)),
                               int(local_state.get("offset", 0)))
        ld = local_state.get("daily") or {}
        rd = repo_state.get("daily") or {}
        if ld.get("date") and (not rd.get("date") or str(ld["date"]) >= str(rd["date"])):
            merged["daily"] = ld
        pend = dict(repo_state.get("pending") or {})
        pend.update(local_state.get("pending") or {})
        if pend:
            merged["pending"] = pend
        cp = [x for x in (local_state.get("channel_posts"), repo_state.get("channel_posts"))
              if isinstance(x, int)]
        if cp:
            merged["channel_posts"] = max(cp)
        write_json(STATE, merged)

        # ٤) الطابور: اتحاد
        write_json(QUEUE, merge_queue(read(QUEUE, []), local_queue))

        sh("date -u +%F > cover-bot/heartbeat.txt")
        sh("git add -A cover-bot covers")
        if not sh("git diff --cached --quiet", check=False)[0]:
            print("مفيش جديد نحفظه")
            return 0
        sh('git -c user.name="cover-bot" -c user.email="cover-bot@users.noreply.github.com" '
           f'commit -q -m "{args.message or "cover-bot"} "')
        code, out = sh("git push -q origin HEAD:main", check=False)
        if code == 0:
            print(f"اتحفظ: {len(fresh)} سطر جديد، {len(local_queue)} في الطابور")
            return 0
        print(f"محاولة الدفع {attempt + 1} فشلت، هعيد:", out[-300:], file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
