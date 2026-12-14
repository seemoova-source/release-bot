#!/usr/bin/env python3
"""بوت أغلفة المكتبة — يستقبل طلبات «NEWNOVEL» من @HamdiAppsbot ويبعت لصاحب الطلب غلافه.

الشغل كله مجاني: مفيش مفتاح، مفيش رصيد، مفيش خدمة مدفوعة.
  ١) getUpdates مع offset محفوظ في state.json (مفيش تكرار).
  ٢) أول ما يلقط طلب: يرد على صاحبه «طلبك وصل».
  ٣) يبني الغلاف (generate.py): خلفية من مولّد مجاني، ولو مش متاح يبنيها بنفسه،
     وبعدين يركّب العنوان العربي واسم الكاتب والإطار.
  ٤) يبعت الصورة لنفس الشات، ويكتب سطر في cover-requests.jsonl.
  ٥) أي طلب يفشل يدخل queue.json ويتعاد في الدورة اللي بعدها (٣ محاولات).

أمثلة:
  python3 bot.py --once --token-file /path/to/token
  python3 bot.py --once --token-file /path/to/token --dry-run
  python3 bot.py --simulate /tmp/updates.json --dry-run     # تجربة من غير تيليجرام
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import generate as cover  # noqa: E402

API = "https://api.telegram.org/bot{token}/{method}"
MAX_PER_RUN = 3          # كام طلب جديد نعالجه في المرة الواحدة
MAX_ATTEMPTS = 3         # محاولات الطلب الواحد قبل ما نعتذر لصاحبه
IMAGE_GAP_SECONDS = 50   # المولّد المجاني بيسمح بصورة كل ٤٥ ثانية على الأقل

PAGE = "seemoova-source.github.io/hamdy-prompt-library"


# ------------------------------------------------------------------ تيليجرام
def tg_call(token: str, method: str, payload: dict | None = None, timeout: int = 60) -> dict:
    url = API.format(token=token, method=method)
    data = json.dumps(payload or {}).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            return json.loads(body)
        except Exception:  # noqa: BLE001
            return {"ok": False, "description": f"HTTP {e.code}: {body[:300]}"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "description": f"{type(e).__name__}: {e}"}


def tg_send_photo(token: str, chat_id, photo_path: str, caption: str, timeout: int = 180) -> dict:
    """sendPhoto بـ multipart — عشان تيليجرام يقبل الصورة من غير رابط عام."""
    boundary = "----coverbot" + uuid.uuid4().hex
    parts: list[bytes] = []

    def field(name: str, value: str):
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
        )

    field("chat_id", str(chat_id))
    field("caption", caption)

    ctype = mimetypes.guess_type(photo_path)[0] or "image/jpeg"
    filename = os.path.basename(photo_path)
    with open(photo_path, "rb") as fh:
        blob = fh.read()
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"{filename}\"\r\n"
        f"Content-Type: {ctype}\r\n\r\n".encode()
    )
    parts.append(blob)
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    body = b"".join(parts)

    url = API.format(token=token, method="sendPhoto")
    req = urllib.request.Request(
        url, data=body, headers={"Content-Type": f"multipart/form-data; boundary={boundary}"}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return json.loads(raw)
        except Exception:  # noqa: BLE001
            return {"ok": False, "description": f"HTTP {e.code}: {raw[:300]}"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "description": f"{type(e).__name__}: {e}"}


# --------------------------------------------------------------------- أدوات
def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def load_json(path: str, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return default


def save_json(path: str, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)


def append_jsonl(path: str, row: dict):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def read_log(path: str) -> list[dict]:
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                try:
                    rows.append(json.loads(line))
                except Exception:  # noqa: BLE001
                    pass
    return rows


def parse_request(text: str) -> dict | None:
    """أول سطر NEWNOVEL وبعده JSON في سطر واحد."""
    if not text:
        return None
    lines = text.strip().splitlines()
    if not lines or not lines[0].strip().startswith("NEWNOVEL"):
        return None
    body = "\n".join(lines[1:]).strip()
    start, end = body.find("{"), body.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        obj = json.loads(body[start : end + 1])
    except Exception:  # noqa: BLE001
        return None
    return obj if isinstance(obj, dict) else None


def slug(text: str, limit: int = 24) -> str:
    keep = "".join(ch if ch.isalnum() else "-" for ch in text).strip("-")
    while "--" in keep:
        keep = keep.replace("--", "-")
    return (keep[:limit] or "novel")


def clean(text, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit]


# -------------------------------------------------------------------- المعالجة
def build_and_send(item: dict, token: str, out_dir: str, dry_run: bool) -> tuple[str, str]:
    """يبني الغلاف (لو لسه مش موجود) ويبعته. بيرجع (الحالة، رسالة الخطأ)."""
    req = item["req"]
    title = item["title"]
    chat_id = item["chat_id"]

    if not item.get("image") or not os.path.exists(item["image"]):
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        out_path = os.path.join(out_dir, f"{slug(title)}-{chat_id}-{stamp}.jpg")
        info = cover.make_cover(req, out_path)
        item["image"] = out_path
        item["how"] = info["how"]

    caption = (
        f"«{title}» — ده غلافها.\n"
        "لو عايز تعديل (لون، خط، أو شكل تاني) ابعتلي هنا وهعمله."
    )
    if dry_run or not token:
        return "ready_dry_run", ""

    res = tg_send_photo(token, chat_id, item["image"], caption)
    if res.get("ok"):
        item["message_id"] = (res.get("result") or {}).get("message_id")
        return "sent", ""
    return "send_failed", str(res.get("description"))[:300]


def process_item(item: dict, token: str, out_dir: str, dry_run: bool,
                 last_image_at: float) -> tuple[str, float, str]:
    if not item.get("image") and last_image_at and time.time() - last_image_at < IMAGE_GAP_SECONDS:
        time.sleep(IMAGE_GAP_SECONDS - (time.time() - last_image_at))
    generated = False
    try:
        status, err = build_and_send(item, token, out_dir, dry_run)
    except Exception as e:  # noqa: BLE001
        status, err = "generation_failed", f"{type(e).__name__}: {e}"[:300]
    if item.get("image"):
        generated = True
    item["attempts"] = int(item.get("attempts", 0)) + 1
    return status, (time.time() if generated else last_image_at), err


def log_row(item: dict, status: str, err: str = "") -> dict:
    row = {
        "ts": now_iso(),
        "update_id": item.get("update_id"),
        "chat_id": item.get("chat_id"),
        "user": item.get("user"),
        "title": item.get("title"),
        "author": item.get("author"),
        "date": (item.get("req") or {}).get("date"),
        "image": item.get("image"),
        "how": item.get("how"),
        "status": status,
        "attempts": item.get("attempts"),
    }
    if err:
        row["error"] = err
    if item.get("message_id"):
        row["message_id"] = item["message_id"]
    return row


def ack(token: str, chat_id, name: str, title: str, dry_run: bool):
    text = (
        f"طلبك وصل يا {name} — الغلاف جاي.\n"
        f"«{title}» هتوصلك هنا في نفس الشات، استنى شوية."
    )
    if not dry_run and token:
        tg_call(token, "sendMessage", {"chat_id": chat_id, "text": text,
                                       "disable_web_page_preview": True})


def tell(token: str, chat_id, text: str, dry_run: bool):
    if not dry_run and token:
        tg_call(token, "sendMessage", {"chat_id": chat_id, "text": text,
                                       "disable_web_page_preview": True})


# ----------------------------------------------------------------------- تشغيل
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--token-file", default=os.environ.get("TELEGRAM_BOT_TOKEN_FILE"))
    ap.add_argument("--state", default=os.path.join(HERE, "state.json"))
    ap.add_argument("--log", default=os.path.join(HERE, "cover-requests.jsonl"))
    ap.add_argument("--queue", default=os.path.join(HERE, "queue.json"))
    ap.add_argument("--out-dir", default=os.path.join(os.path.dirname(HERE), "covers"))
    ap.add_argument("--once", action="store_true", help="دورة واحدة وبس (الافتراضي)")
    ap.add_argument("--dry-run", action="store_true", help="من غير أي إرسال على تيليجرام")
    ap.add_argument("--simulate", help="ملف JSON فيه updates للتجربة من غير تيليجرام")
    args = ap.parse_args()

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    if not token and args.token_file:
        token = open(args.token_file, encoding="utf-8").read().strip()
    if not token and not args.simulate:
        print("مفيش توكن: هات ملف التوكن أو TELEGRAM_BOT_TOKEN", file=sys.stderr)
        return 2

    os.makedirs(args.out_dir, exist_ok=True)
    state = load_json(args.state, {"offset": 0})
    queue = load_json(args.queue, [])
    last_image_at = 0.0
    summary = {"retried": 0, "new": 0, "sent": 0, "queued": 0, "dropped": 0}

    # ١) اللي فشل قبل كده
    still = []
    for item in queue:
        status, last_image_at, err = process_item(item, token, args.out_dir, args.dry_run, last_image_at)
        append_jsonl(args.log, log_row(item, status, err))
        summary["retried"] += 1
        if status in ("sent", "ready_dry_run"):
            summary["sent"] += 1
        elif item["attempts"] >= MAX_ATTEMPTS:
            summary["dropped"] += 1
            tell(token, item["chat_id"],
                 f"معلش يا {item['user']}، غلاف «{item['title']}» مش راضي يتعمل عندي.\n"
                 f"ابعت الطلب تاني من الصفحة وهجيبه على وش تاني: {PAGE}", args.dry_run)
        else:
            still.append(item)
    queue = still

    # ٢) الجديد
    if args.simulate:
        updates = load_json(args.simulate, [])
        if isinstance(updates, dict):
            updates = updates.get("result", [])
    else:
        res = tg_call(token, "getUpdates", {
            "offset": state.get("offset", 0), "limit": 100, "timeout": 0,
            "allowed_updates": ["message"],
        })
        if not res.get("ok"):
            print(f"getUpdates فشل: {res.get('description')}", file=sys.stderr)
            save_json(args.queue, queue)
            return 1
        updates = res.get("result") or []

    seen = {
        (r.get("chat_id"), r.get("title"), r.get("date"))
        for r in read_log(args.log)
        if r.get("status") in ("sent", "ready_dry_run")
    }
    for upd in updates:
        text = ((upd.get("message") or {}).get("text") or "")
        if not text.strip().startswith("NEWNOVEL"):
            state["offset"] = max(state.get("offset", 0), (upd.get("update_id") or 0) + 1)
            continue
        if summary["new"] >= MAX_PER_RUN:
            print(f"في طلبات أكتر من {MAX_PER_RUN} — الباقي في الدورة الجاية", file=sys.stderr)
            break
        state["offset"] = max(state.get("offset", 0), (upd.get("update_id") or 0) + 1)
        summary["new"] += 1

        msg = upd.get("message") or {}
        chat = msg.get("chat") or {}
        user = msg.get("from") or {}
        chat_id = chat.get("id")
        name = clean(user.get("first_name") or user.get("username")
                     or chat.get("first_name") or "صاحب الرواية", 40)
        req = parse_request(text) or {}
        title = clean(req.get("title"), 120)
        author = clean(req.get("author"), 80)
        prompt = str(req.get("prompt") or "").strip()
        desc = str(req.get("description") or "").strip()

        if not req or not title or not (prompt or desc):
            tell(token, chat_id,
                 "وصلت رسالتك، بس الطلب ناقص (مفيش اسم رواية أو وصف).\n"
                 f"ارجع للصفحة وابعت الطلب تاني من زرار الإرسال: {PAGE}", args.dry_run)
            append_jsonl(args.log, {
                "ts": now_iso(), "update_id": upd.get("update_id"), "chat_id": chat_id,
                "user": name, "title": title, "status": "incomplete",
            })
            continue

        if (chat_id, title, req.get("date")) in seen:
            print(f"الطلب ده اتعمل قبل كده ({title}) — مش هيتكرر", file=sys.stderr)
            continue

        item = {
            "update_id": upd.get("update_id"), "chat_id": chat_id, "user": name,
            "title": title, "author": author, "req": req, "attempts": 0,
        }
        ack(token, chat_id, name, title, args.dry_run)
        status, last_image_at, err = process_item(item, token, args.out_dir, args.dry_run, last_image_at)
        append_jsonl(args.log, log_row(item, status, err))
        if status in ("sent", "ready_dry_run"):
            summary["sent"] += 1
        else:
            queue.append(item)
            summary["queued"] += 1

    if not args.simulate:
        save_json(args.state, state)
    save_json(args.queue, queue)
    print(json.dumps({**summary, "updates": len(updates), "offset": state.get("offset"),
                      "queue": len(queue)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
