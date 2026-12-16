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
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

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


def tell(token: str, chat_id, text: str, dry_run: bool, markup: dict | None = None):
    if dry_run or not token:
        print(f"[dry] {chat_id}: {text[:300]}", file=sys.stderr)
        return
    if token:
        payload = {"chat_id": chat_id, "text": text, "disable_web_page_preview": True}
        if markup:
            payload["reply_markup"] = markup
        res = tg_call(token, "sendMessage", payload)
        if not res.get("ok"):
            print(f"[tell] فشل الإرسال لـ{chat_id}: {res.get('description')}", file=sys.stderr,
                  flush=True)


# ------------------------------------------------------ أوامر حمدي الشخصية
# «فصل النهاردة» / «إحصائيات» / «غلاف» — على نفس البوت @HamdiAppsbot.
# الأرقام كلها من ملفات المكتبة نفسها (library.json) وآخر قراءة حقيقية من تيليجرام.

LIB_PATH = os.path.join(HERE, "library.json")
CHANNEL = "@seemoova_novels"
TG_LIMIT = 3800
TZ = "Africa/Cairo"
STORY_KIND = {"story": "قصة قصيرة", "novel": "رواية"}

_lib_cache: dict = {}


def library() -> dict:
    if not _lib_cache:
        _lib_cache.update(load_json(LIB_PATH, {"stats": {}, "works": []}))
    return _lib_cache


def ar(value) -> str:
    return str(value).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))


def norm(text: str) -> str:
    """تطبيع عربي بسيط عشان الأوامر تتقري بأي كتابة (الهمزات، التاء المربوطة، التشكيل)."""
    t = text or ""
    # الهمزات والتاء المربوطة الأول، وبعدين التشكيل — الترتيب مهم
    for a, b in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ٱ", "ا"), ("ة", "ه"), ("ى", "ي"),
                 ("ؤ", "و"), ("ئ", "ي")):
        t = t.replace(a, b)
    t = unicodedata.normalize("NFKD", t)
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = re.sub(r"[^\w\s/]+", " ", t.lower())
    return " ".join(t.split())


def fetch_text(url: str, timeout: int = 60) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "cover-bot/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def fetch_json(url: str, timeout: int = 60):
    return json.loads(fetch_text(url, timeout))


def sequence(lib: dict) -> list[dict]:
    """ترتيب «فصل النهاردة»: القصص القصيرة الأول (أحدث حاجة في المكتبة) وبعدها الروايات."""
    kinds = lib.get("order") or ["story", "novel"]
    out: list[dict] = []
    for kind in kinds:
        out.extend(w for w in lib.get("works", []) if w.get("kind") == kind)
    return out


def chapter_at(lib: dict, pos: int) -> tuple[dict, dict, int]:
    works = sequence(lib)
    total = sum(len(w["chapters"]) for w in works)
    if total:
        pos %= total
    upto = 0
    for w in works:
        if pos < upto + len(w["chapters"]):
            return w, w["chapters"][pos - upto], pos
        upto += len(w["chapters"])
    return works[0], works[0]["chapters"][0], 0


def chapter_text(work: dict, chapter: dict) -> str:
    ref = chapter["ref"]
    if work["kind"] == "novel":
        path, idx = ref.split("#")
        data = fetch_json("https://raw.githubusercontent.com/seemoova-source/siraj-web/main/" + path)
        return (data["chapters"][int(idx)].get("x") or "").strip()
    return fetch_text("https://raw.githubusercontent.com/seemoova-source/"
                      "seven-chapters/main/data/" + ref).strip()


def split_chunks(text: str, limit: int = TG_LIMIT) -> list[str]:
    parts, cur = [], ""
    for para in text.split("\n"):
        para = para.rstrip()
        while len(para) > limit:  # فقرة أطول من رسالة
            cut = para.rfind(" ", 0, limit)
            cut = cut if cut > 200 else limit
            if cur:
                parts.append(cur)
                cur = ""
            parts.append(para[:cut])
            para = para[cut:].lstrip()
        if not para:
            continue
        if cur and len(cur) + len(para) + 1 > limit:
            parts.append(cur)
            cur = para
        else:
            cur = f"{cur}\n{para}" if cur else para
    if cur:
        parts.append(cur)
    return parts or [""]


def chapter_header(work: dict, chapter: dict, pos: int, total: int) -> str:
    label = STORY_KIND.get(work["kind"], "")
    genre = f" • {work['genre']}" if work.get("genre") else ""
    line = chapter.get("label") or ""
    title = chapter.get("title") or ""
    if line and title and line not in title:
        chapter_line = f"{line} — {title}"
    else:
        chapter_line = title or line
    return (
        f"📖 فصل النهاردة\n\n"
        f"«{work['title']}» — {label}{genre}\n"
        f"{chapter_line}\n"
        f"({ar(pos + 1)} من {ar(total)})\n\n"
        f"{work.get('site', '')}"
    )


def send_daily(token: str, chat_id, state: dict, dry_run: bool, advance: bool = False) -> dict:
    lib = library()
    total = int((lib.get("stats") or {}).get("chapters") or 0)
    today = datetime.now(ZoneInfo(TZ)).date().isoformat()
    daily = state.get("daily") or {}
    same_day = daily.get("date") == today and "pos" in daily
    if advance:
        pos = int(daily.get("pos", -1)) + 1
    elif same_day:
        pos = int(daily["pos"])
    else:
        pos = int(daily.get("pos", -1)) + 1

    work, chapter, pos = chapter_at(lib, pos)
    text = chapter_text(work, chapter)
    if not text:
        tell(token, chat_id, "مش لاقي نص الفصل ده في ملفات المكتبة دلوقتي. جرّب تاني بعد شوية.",
             dry_run)
        return {"ok": False, "reason": "empty_text"}

    state["daily"] = {"date": today, "pos": pos}
    tell(token, chat_id, chapter_header(work, chapter, pos, total), dry_run)

    parts = split_chunks(text)
    for i, part in enumerate(parts, 1):
        prefix = f"({ar(i)}/{ar(len(parts))})\n" if len(parts) > 1 else ""
        tell(token, chat_id, prefix + part, dry_run)

    footer = (f"ده كان «{work['title']}» — {ar(pos + 1)} من {ar(total)} فصل في المكتبة.\n"
              "لو عايز اللي بعده دلوقتي: «فصل تاني».")
    if same_day and not advance:
        footer = "ده نفس فصل النهاردة. لو عايز اللي بعده: «فصل تاني»."
    tell(token, chat_id, footer, dry_run)
    return {"ok": True, "work": work["title"], "chapter": chapter.get("title"), "pos": pos,
            "parts": len(parts)}


def channel_numbers(token: str, state: dict) -> dict:
    out = {"members": None, "posts": None}
    res = tg_call(token, "getChatMemberCount", {"chat_id": CHANNEL})
    if res.get("ok"):
        out["members"] = res.get("result")
    try:
        html = fetch_text(f"https://t.me/s/{CHANNEL.lstrip('@')}", timeout=30)
        ids = [int(x) for x in re.findall(r'data-post="[^/]+/(\d+)"', html)]
        if ids:
            out["posts"] = max(ids)
    except Exception as e:  # noqa: BLE001
        print(f"[stats] عدد البوستات مش متاح ({e})", file=sys.stderr)
    if out["posts"] is None:
        out["posts"] = (state.get("channel_posts") if isinstance(state.get("channel_posts"), int)
                        else None)
    elif out["posts"]:
        state["channel_posts"] = out["posts"]
    return out


def send_stats(token: str, chat_id, state: dict, dry_run: bool) -> dict:
    lib = library()
    st = lib.get("stats") or {}
    ch = channel_numbers(token, state)
    members = ar(ch["members"]) if ch["members"] is not None else "مش معروف دلوقتي"
    posts = ar(ch["posts"]) if ch["posts"] is not None else "مش معروف دلوقتي"
    text = (
        "📊 إحصائيات المكتبة والقناة\n\n"
        "📚 المكتبة\n"
        f"• الأعمال: {ar(st.get('works', 0))} "
        f"({ar(st.get('novels', 0))} رواية طويلة + {ar(st.get('stories', 0))} قصة قصيرة)\n"
        f"• الفصول: {ar(st.get('chapters', 0))} "
        f"({ar(st.get('novel_chapters', 0))} في الروايات + {ar(st.get('story_chapters', 0))} في القصص)\n"
        f"• الأنواع الأدبية: {ar(st.get('genres', 0))}\n"
        f"• الأغلفة: {ar(st.get('covers', 0))} "
        f"({ar(st.get('covers_front', 0))} أمامي + {ar(st.get('covers_back', 0))} خلفي)\n\n"
        "📣 القناة «حكاية نوح والهدهد»\n"
        f"• الأعضاء: {members}\n"
        f"• البوستات: {posts}\n\n"
        f"أرقام المكتبة متقراية من ملفاتها نفسها (آخر بناء {ar(lib.get('built', ''))})، "
        "وأرقام القناة لحظة الطلب."
    )
    tell(token, chat_id, text, dry_run)
    return {"members": ch["members"], "posts": ch["posts"]}


def cover_ask_title(token: str, chat_id, state: dict, dry_run: bool):
    state.setdefault("pending", {})[str(chat_id)] = {"step": "title", "ts": time.time()}
    tell(token, chat_id,
         "غلاف جديد — تمام.\n\n١) ابعتلي اسم الرواية في رسالة لوحدها.",
         dry_run)


def cover_ask_desc(token: str, chat_id, state: dict, dry_run: bool):
    tell(token, chat_id,
         "٢) ابعت النوع والوصف في رسالة واحدة:\n"
         "• أول سطر: النوع (رومانسي، فانتازيا، درامي…)\n"
         "• وبعده: وصف الغلاف اللي في دماغك\n\n"
         "لو مش عايز وصف، اكتب «من غير وصف» وأنا أبني الغلاف من اسم الرواية ونوعها.",
         dry_run)


def cover_build(token: str, chat_id, state: dict, args, dry_run: bool, last_image_at: float):
    pending = state.setdefault("pending", {})
    item_state = pending.pop(str(chat_id), {})
    title = clean(item_state.get("title"), 120)
    raw = item_state.get("desc_text") or ""

    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    genre, desc = "", ""
    if len(lines) > 1:
        genre, desc = lines[0][:40], "\n".join(lines[1:])[:600]
    elif lines:
        one = norm(lines[0])
        if one not in ("من غير وصف", "بدون وصف", "مفيش وصف", "من غير"):
            desc = lines[0][:600]

    bits = []
    if desc:
        bits.append("موضوع الغلاف: " + desc)
    bits.append("عالم الرواية: رواية عربية" + (f" — نوعها {genre}" if genre else ""))
    if genre:
        bits.append("وتحت العنوان السطر: رواية " + genre)
    req = {
        "title": title,
        "author": "حمدي خالد",
        "description": desc or (f"رواية {genre}" if genre else title),
        "prompt": "\n".join(bits),
        "genre": genre,
        "date": now_iso(),
        "source": "telegram-command",
    }
    item = {"update_id": None, "chat_id": chat_id, "user": "حمدي", "title": title,
            "author": "حمدي خالد", "req": req, "attempts": 0}
    tell(token, chat_id, f"تمام، شغال على غلاف «{title}». هيوصلك هنا أول ما يخلص.", dry_run)
    status, last_image_at, err = process_item(item, token, args.out_dir, dry_run, last_image_at)
    append_jsonl(args.log, log_row(item, status, err))
    if status not in ("sent", "ready_dry_run"):
        # نفس دورة الطلبات: يدخل الطابور ويتعاد
        (state.setdefault("_queue_extra", [])).append(item)
        tell(token, chat_id,
             "الغلاف وقع في النص. حطيته في طابور الطلبات وهيتعاد لوحده، "
             "ولو رجع يفشل هبعتلك.", dry_run)
    return status, last_image_at


def commands_menu():
    return [
        {"command": "chapter", "description": "فصل النهاردة من المكتبة"},
        {"command": "next", "description": "الفصل اللي بعده"},
        {"command": "stats", "description": "إحصائيات المكتبة والقناة"},
        {"command": "cover", "description": "اطلب غلاف جديد"},
        {"command": "cancel", "description": "إلغاء طلب الغلاف"},
    ]


PORTAL_URL = "https://seemoova-source.github.io/siraj-web/apps/"


def portal_keyboard() -> dict:
    """زرار واحد يفتح بوابة كل برامج حمدي جوّه تيليجرام."""
    return {"inline_keyboard": [[{"text": "🚀 افتح بوابة البرامج", "web_app": {"url": PORTAL_URL}}]]}


def setup_bot_ui(token: str, dry_run: bool) -> None:
    """منيو الأوامر + زرار المنيو اللي بيفتح البوابة — مرة كل تشغيل."""
    if dry_run or not token:
        return
    res = tg_call(token, "setMyCommands", {"commands": commands_menu()})
    if not res.get("ok"):
        print(f"[ui] منيو الأوامر: {res.get('description')}", file=sys.stderr, flush=True)
    res = tg_call(token, "setChatMenuButton", {"menu_button": {
        "type": "web_app", "text": "برامج حمدي", "web_app": {"url": PORTAL_URL}}})
    if not res.get("ok"):
        print(f"[ui] زرار المنيو: {res.get('description')}", file=sys.stderr, flush=True)


WELCOME = (
    "أهلاً يا حمدي 👋\n\n"
    "دوس على الزرار اللي تحت تفتح بوابة كل برامجك وألعابك في تيليجرام على طول.\n\n"
    "وأوامري:\n"
    "• «فصل النهاردة» — أبعتلك فصل من مكتبتك، كل يوم فصل جديد.\n"
    "• «فصل تاني» — اللي بعده على طول.\n"
    "• «إحصائيات» — أرقام المكتبة والقناة.\n"
    "• «غلاف» — طلب غلاف جديد، وأعمله وأبعتهولك هنا.\n\n"
    "أو من المنيو تحت: /chapter /stats /cover"
)


def handle_personal(text: str, chat: dict, user: dict, token: str, state: dict,
                    args, dry_run: bool, last_image_at: float) -> tuple[bool, float]:
    """يرجّع (اتعامل معاه؟، آخر وقت صورة)."""
    chat_id = chat.get("id")
    cmd = norm(text)
    print(f"[cmd] user={user.get('id')} chat={chat_id} type={chat.get('type')} text={cmd[:60]!r}",
          flush=True)
    pending = state.setdefault("pending", {})
    owners = {x.strip() for x in (os.environ.get("BOT_OWNER_IDS") or "").split(",") if x.strip()}
    if not owners:
        # fail-closed: لو الإعداد ناقص، مفيش أي owner — ولا حمدي نفسه
        print("[guard] BOT_OWNER_IDS فاضي أو مش موجود — الأوامر الشخصية مقفولة تمامًا",
              file=sys.stderr, flush=True)
        tell(token, chat_id, "الأوامر الشخصية مقفولة دلوقتي (إعداد ناقص عند صاحب البوت).",
             dry_run)
        return True, last_image_at
    is_owner = str(user.get("id")) in owners

    # الأوامر العامة
    if cmd in ("/start", "start", "ابدأ", "الاوامر", "اوامر", "help", "/help", "مساعده"):
        tell(token, chat_id, WELCOME, dry_run, markup=portal_keyboard())
        return True, last_image_at

    if not is_owner:
        tell(token, chat_id,
             "البوت ده بيبعت أغلفة المكتبة.\n"
             f"لو عايز غلاف لروايتك، ابعت طلبك من صفحة المكتبة: {PAGE}", dry_run)
        return True, last_image_at

    if cmd in ("/cancel", "cancel", "الغاء", "بلاش", "الغي"):
        if str(chat_id) in pending:
            pending.pop(str(chat_id), None)
            tell(token, chat_id, "تمام، لغيت طلب الغلاف.", dry_run)
        else:
            tell(token, chat_id, "مفيش طلب غلاف مفتوح أصلاً.", dry_run)
        return True, last_image_at

    if cmd in ("/chapter", "chapter", "فصل النهارده", "فصل النهاردة", "فصل اليوم", "فصل"):
        pending.pop(str(chat_id), None)
        send_daily(token, chat_id, state, dry_run)
        return True, last_image_at

    if cmd in ("/next", "next", "فصل تاني", "فصل تانى", "اللي بعده", "الفصل اللي بعده"):
        pending.pop(str(chat_id), None)
        send_daily(token, chat_id, state, dry_run, advance=True)
        return True, last_image_at

    if cmd in ("/stats", "stats", "احصائيات", "الاحصائيات", "احصاءيات", "احصاييات",
               "الاحصاييات", "stat"):
        pending.pop(str(chat_id), None)
        send_stats(token, chat_id, state, dry_run)
        return True, last_image_at

    if cmd in ("/cover", "cover", "غلاف", "عايز غلاف", "غلاف جديد"):
        cover_ask_title(token, chat_id, state, dry_run)
        return True, last_image_at

    # خطوات طلب الغلاف
    step = (pending.get(str(chat_id)) or {}).get("step")
    if step == "title":
        title = clean(text, 120)
        if len(norm(title)) < 2:
            tell(token, chat_id, "اسم الرواية قصير أوي — ابعتهولي تاني.", dry_run)
            return True, last_image_at
        pending[str(chat_id)] = {"step": "desc", "title": title, "ts": time.time()}
        cover_ask_desc(token, chat_id, state, dry_run)
        return True, last_image_at

    if step == "desc":
        pending[str(chat_id)]["step"] = "build"
        pending[str(chat_id)]["desc_text"] = text
        status, last_image_at = cover_build(token, chat_id, state, args, dry_run, last_image_at)
        return True, last_image_at

    # رسالة عادية في الخاص: نساعده
    if chat.get("type") == "private":
        tell(token, chat_id,
             "مش فاهم الرسالة دي كأمر.\n\n" + WELCOME, dry_run, markup=portal_keyboard())
        return True, last_image_at
    return False, last_image_at


def git_commit(message: str) -> None:
    """يحفظ الحالة في الريبو من غير ما يوقف البوت لو الدفع فشل."""
    root = os.path.dirname(HERE)

    def sh(cmd: str):
        return subprocess.run(cmd, shell=True, capture_output=True, text=True, cwd=root)

    sh("git add -A cover-bot covers")
    if sh("git diff --cached --quiet").returncode == 0:
        return
    sh('git -c user.name="cover-bot" -c user.email="cover-bot@users.noreply.github.com" '
       f'commit -q -m "{message}"')
    for _ in range(3):
        sh("git pull --rebase --autostash -q origin main")
        if sh("git push -q origin HEAD:main").returncode == 0:
            return
        time.sleep(5)
    print("تحذير: الحالة اتحفظت محليًا بس الدفع للريبو فشل", file=sys.stderr)


def seen_keys(log_path: str) -> set:
    return {
        (r.get("chat_id"), r.get("title"), r.get("date"))
        for r in read_log(log_path)
        if r.get("status") in ("sent", "ready_dry_run")
    }


def handle_updates(updates, token, args, state, queue, summary, last_image_at, seen):
    """بيدّي كل تحديث على مساره: طلب غلاف من الموقع (NEWNOVEL) أو أمر شخصي."""
    for upd in updates:
        msg = upd.get("message") or {}
        text = (msg.get("text") or "")
        state["offset"] = max(state.get("offset", 0), (upd.get("update_id") or 0) + 1)

        if not text.strip().startswith("NEWNOVEL"):
            handled, last_image_at = handle_personal(
                text, msg.get("chat") or {}, msg.get("from") or {},
                token, state, args, args.dry_run, last_image_at)
            if handled:
                summary["new"] += 1
            continue

        if summary["new"] >= MAX_PER_RUN:
            print(f"في طلبات أكتر من {MAX_PER_RUN} — الباقي في الدورة الجاية", file=sys.stderr)
            break
        summary["new"] += 1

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
        status, last_image_at, err = process_item(item, token, args.out_dir, args.dry_run,
                                                  last_image_at)
        append_jsonl(args.log, log_row(item, status, err))
        if status in ("sent", "ready_dry_run"):
            summary["sent"] += 1
        else:
            queue.append(item)
            summary["queued"] += 1
    return last_image_at


def retry_queue(queue, token, args, last_image_at, summary):
    still = []
    for item in queue:
        status, last_image_at, err = process_item(item, token, args.out_dir, args.dry_run,
                                                  last_image_at)
        append_jsonl(args.log, log_row(item, status, err))
        summary["retried"] += 1
        if status in ("sent", "ready_dry_run"):
            summary["sent"] += 1
        elif int(item.get("attempts", 0)) >= MAX_ATTEMPTS:
            summary["dropped"] += 1
            tell(token, item["chat_id"],
                 f"معلش يا {item['user']}، غلاف «{item['title']}» مش راضي يتعمل عندي.\n"
                 f"ابعت الطلب تاني من الصفحة وهجيبه على وش تاني: {PAGE}", args.dry_run)
        else:
            still.append(item)
    return still, last_image_at


def run_loop(token: str, args) -> int:
    """تشغيل مستمر: يسأل تيليجرام كل شوية ويحفظ الحالة في الريبو."""
    state = load_json(args.state, {"offset": 0})
    state.setdefault("daily", {})
    state.setdefault("pending", {})
    deadline = time.time() + args.max_minutes * 60
    last_image_at = 0.0
    last_commit = 0.0
    last_retry = time.time()
    setup_bot_ui(token, args.dry_run)
    print(f"[loop] بدأ — هيفضل شغال {args.max_minutes} دقيقة", flush=True)
    while time.time() < deadline:
        queue = load_json(args.queue, [])
        summary = {"retried": 0, "new": 0, "sent": 0, "queued": 0, "dropped": 0}
        res = tg_call(token, "getUpdates", {
            "offset": state.get("offset", 0), "limit": 100, "timeout": 50,
            "allowed_updates": ["message"]}, timeout=75)
        if not res.get("ok"):
            print(f"getUpdates فشل: {res.get('description')}", file=sys.stderr, flush=True)
            time.sleep(10)
            continue
        updates = res.get("result") or []
        try:
            if updates:
                last_image_at = handle_updates(updates, token, args, state, queue, summary,
                                               last_image_at, seen_keys(args.log))
            if queue and time.time() - last_retry > 600:
                last_retry = time.time()
                queue, last_image_at = retry_queue(queue, token, args, last_image_at, summary)
        except Exception as e:  # noqa: BLE001
            print(f"[loop] غلطة في الدورة ({type(e).__name__}: {e})", file=sys.stderr, flush=True)
        queue.extend(state.pop("_queue_extra", []))
        save_json(args.state, state)
        save_json(args.queue, queue)

        now = time.time()
        if updates or now - last_commit > 1800:
            last_commit = now
            with open(os.path.join(HERE, "heartbeat.txt"), "w", encoding="utf-8") as fh:
                fh.write(datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S %z"))
            git_commit(f"bot: {now_iso()} — {json.dumps(summary, ensure_ascii=False)}")
            print(f"[loop] {now_iso()} {summary}", flush=True)
    git_commit(f"bot: خروج {now_iso()}")
    print("[loop] خلص الوقت — خرج", flush=True)
    return 0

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
    ap.add_argument("--loop", action="store_true", help="يفضل شغال ويسأل تيليجرام باستمرار")
    ap.add_argument("--max-minutes", type=int, default=300, help="أقصى مدة للتشغيل المستمر")
    args = ap.parse_args()

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    if not token and args.token_file:
        token = open(args.token_file, encoding="utf-8").read().strip()
    if not token and not args.simulate:
        print("مفيش توكن: هات ملف التوكن أو TELEGRAM_BOT_TOKEN", file=sys.stderr)
        return 2

    os.makedirs(args.out_dir, exist_ok=True)

    if args.loop:
        return run_loop(token, args)

    state = load_json(args.state, {"offset": 0})
    state.setdefault("daily", {})
    state.setdefault("pending", {})
    queue = load_json(args.queue, [])
    if not args.simulate:
        setup_bot_ui(token, args.dry_run)
    last_image_at = 0.0
    summary = {"retried": 0, "new": 0, "sent": 0, "queued": 0, "dropped": 0}

    queue, last_image_at = retry_queue(queue, token, args, last_image_at, summary)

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

    last_image_at = handle_updates(updates, token, args, state, queue, summary,
                                   last_image_at, seen_keys(args.log))

    if not args.simulate:
        save_json(args.state, state)
    queue.extend(state.pop("_queue_extra", []))
    save_json(args.queue, queue)
    print(json.dumps({**summary, "updates": len(updates), "offset": state.get("offset"),
                      "queue": len(queue)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
