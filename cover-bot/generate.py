#!/usr/bin/env python3
"""يبني غلاف رواية من طلب المكتبة — كله مجاني وبمن غير أي مفتاح.

الخطوات:
  ١) يقرا الطلب (title, author, description, prompt) ويطلّع منه وصف المشهد بالعربي.
  ٢) يترجم الوصف للإنجليزي ببوليناشنز (مجاني، من غير مفتاح) عشان الرسم يطلع أدق.
  ٣) يرسم خلفية الغلاف ببوليناشنز (مجاني). لو فشل أو خلص، يرسم خلفية برمجيًا بنفسه.
  ٤) يركّب الغلاف: عنوان عربي فخم + سطر تحت العنوان + اسم الكاتب + إطار ذهبي ولمعة.

مفيش أي خدمة مدفوعة ولا مفتاح ولا رصيد. لو كل حاجة فشلت، الغلاف يطلع برمجيًا بالكامل.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONT_DIR = os.path.join(HERE, "fonts")
W, H = 1200, 1800

try:  # لو Pillow متبني بـ raqm، تشكيل العربي بيحصل لوحده
    from PIL import features as _features
    HAVE_RAQM = bool(_features.check("raqm"))
except Exception:  # pragma: no cover
    HAVE_RAQM = False

if not HAVE_RAQM:
    try:
        import arabic_reshaper
        from bidi.algorithm import get_display
    except Exception:  # pragma: no cover
        arabic_reshaper = None
        get_display = None

GOLD = (232, 200, 122)
GOLD_DARK = (176, 140, 66)
CREAM = (246, 240, 228)

PALETTES = [
    ((10, 16, 34), (32, 52, 96), (198, 158, 74)),     # كحلي وذهبي
    ((12, 28, 22), (26, 74, 58), (206, 176, 96)),     # أخضر زمردي
    ((30, 10, 16), (96, 26, 40), (214, 168, 98)),     # نبيتي
    ((18, 14, 30), (58, 36, 92), (196, 172, 210)),    # بنفسجي ليلي
    ((26, 18, 10), (92, 62, 26), (226, 190, 120)),    # عنبري
]


# ---------------------------------------------------------------- طلب → وصف
def brief_from_request(req: dict) -> dict:
    """يطلّع من نص الطلب: المشهد، عالم الرواية، اللون والأسلوب، والسطر تحت العنوان."""
    prompt = (req.get("prompt") or "").strip()
    desc = (req.get("description") or "").strip()

    def grab(label: str) -> str:
        m = re.search(rf"{label}\s*:?\s*([^\n]+)", prompt)
        if not m:
            return ""
        return m.group(1).strip().rstrip(".。").strip()

    theme = grab("موضوع الغلاف") or desc
    world = grab("عالم الرواية")
    style = grab("اللون والأسلوب")
    tagline = grab("وتحت العنوان السطر")
    if not tagline:
        m = re.search(r"السطر\s*:\s*([^\n]+)", prompt)
        tagline = m.group(1).strip() if m else ""

    scene_bits = [b for b in (theme, world) if b]
    return {
        "scene_ar": ". ".join(scene_bits)[:600],
        "style_ar": style[:200],
        "tagline": tagline[:120],
        "description": desc,
    }


def _post_json(url: str, payload: dict, timeout: int = 90):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def _retry_after(err) -> float:
    try:
        v = err.headers.get("Retry-After") if getattr(err, "headers", None) else None
        return float(v) if v else 0.0
    except Exception:  # noqa: BLE001
        return 0.0


def translate_to_english(brief: dict) -> str:
    """ترجمة مجانية (بوليناشنز نص). لو فشلت، بيرجع فاضي والمشهد العربي بيتستخدم زي ما هو."""
    scene = brief["scene_ar"]
    if not scene:
        return ""
    style = brief["style_ar"]
    ask = (
        "You turn an Arabic novel's theme into ONE short English prompt for an image model. "
        "Describe only scenery, mood, lighting and palette. No people's faces, no text, no lettering, "
        "no watermark. Max 45 words. Output only the English sentence.\n\n"
        f"Theme: {scene}\n" + (f"Style and colour: {style}\n" if style else "")
    )
    for attempt in range(3):
        try:
            out = _post_json(
                "https://text.pollinations.ai/openai",
                {"model": "openai-fast", "messages": [{"role": "user", "content": ask}]},
                timeout=90,
            )
            text = (out.get("choices") or [{}])[0].get("message", {}).get("content", "")
            text = re.sub(r"\s+", " ", text).strip().strip('"').strip()
            if text:
                return text[:400]
        except Exception as e:  # noqa: BLE001
            wait = min(_retry_after(e) or 5.0 * (attempt + 1), 60.0)
            print(f"[translate] محاولة {attempt + 1} فشلت ({e}) — هستنى {wait:.0f}ث", file=sys.stderr)
            time.sleep(wait)
    return ""


def image_prompt(english: str, arabic: str) -> str:
    base = english or arabic
    return (
        "Luxurious novel cover artwork, vertical 2:3, cinematic. "
        f"{base} "
        "Painterly digital art, rich deep shadows, warm rim light, intricate atmosphere, "
        "empty darker space at the top third for a title, "
        "no text, no letters, no words, no calligraphy, no typography, no watermark, no logo, no border."
    )


def strip_logo(img: Image.Image) -> Image.Image:
    """النسخة المجانية بتحط علامة pollinations أسفل الصورة — نقصّ آخر ٧٪."""
    w, h = img.size
    return img.crop((0, 0, w, int(h * 0.93)))


def fetch_ai_background(prompt: str, seed: int) -> Image.Image | None:
    """رسم مجاني من بوليناشنز — من غير مفتاح ومن غير رصيد. محاولات محدودة."""
    for attempt in range(3):
        q = urllib.parse.urlencode(
            {"width": 832, "height": 1248, "model": "sana", "nologo": "true", "seed": seed}
        )
        url = f"https://image.pollinations.ai/prompt/{urllib.parse.quote(prompt[:900])}?{q}"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "cover-bot/1.0"})
            with urllib.request.urlopen(req, timeout=150) as r:
                raw = r.read()
            if len(raw) < 5000:
                raise ValueError(f"صورة صغيرة أوي ({len(raw)} بايت)")
            img = Image.open(io.BytesIO(raw))
            img.load()
            return strip_logo(img.convert("RGB"))
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = e.read().decode("utf-8", "replace")[:160].replace("\n", " ")
            except Exception:  # noqa: BLE001
                pass
            wait = min(_retry_after(e) or 6.0 * (attempt + 1), 60.0)
            print(f"[image] محاولة {attempt + 1} فشلت (HTTP {e.code}) {detail} — هستنى {wait:.0f}ث",
                  file=sys.stderr)
            if e.code == 400 and attempt == 0:
                prompt = prompt[:260]  # جرّب وصف أقصر
                continue
            time.sleep(wait)
        except Exception as e:  # noqa: BLE001
            wait = min(_retry_after(e) or 6.0 * (attempt + 1), 60.0)
            print(f"[image] محاولة {attempt + 1} فشلت ({e}) — هستنى {wait:.0f}ث", file=sys.stderr)
            time.sleep(wait)
    return None


# ------------------------------------------------------- خلفية برمجية (بديلة)
def procedural_background(seed: int, palette=None) -> Image.Image:
    rnd = random.Random(seed)
    dark, mid, accent = palette or rnd.choice(PALETTES)
    # تدرّج رأسي هادي
    small = Image.new("RGB", (60, 180), dark)
    d = ImageDraw.Draw(small)
    for y in range(180):
        t = y / 179
        col = tuple(int(dark[i] + (mid[i] - dark[i]) * (t ** 0.7)) for i in range(3))
        d.line([(0, y), (60, y)], fill=col)
    img = small.resize((W, H), Image.LANCZOS)

    # هالات ضوئية ناعمة
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for _ in range(4):
        cx, cy = rnd.randint(int(W * .1), int(W * .9)), rnd.randint(int(H * .1), int(H * .8))
        rad = rnd.randint(int(W * .25), int(W * .6))
        col = tuple(min(255, int(c + accent[i] * rnd.uniform(0.25, 0.55))) for i, c in enumerate(mid))
        gd.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=col)
    glow = glow.filter(ImageFilter.GaussianBlur(110))
    img = Image.blend(img, glow, 0.45)

    # زخرفة مركزية: نجمة ثمانية داخل حلقات
    orn = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(orn)
    cx, cy = W // 2, int(H * 0.42)
    import math
    for rings, rad, alpha in ((1, int(W * 0.34), 95), (1, int(W * 0.28), 75), (1, int(W * 0.13), 105)):
        od.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=accent + (alpha,), width=2)
    for k in range(16):
        a = math.pi * 2 * k / 16
        r1, r2 = int(W * 0.12), int(W * 0.33)
        od.line([(cx + r1 * math.cos(a), cy + r1 * math.sin(a)),
                 (cx + r2 * math.cos(a), cy + r2 * math.sin(a))], fill=accent + (45,), width=2)
    star = []
    for k in range(16):
        a = math.pi * 2 * k / 16 - math.pi / 2
        rr = int(W * 0.20) if k % 2 == 0 else int(W * 0.085)
        star.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    od.polygon(star, outline=accent + (115,), width=3)
    img = Image.alpha_composite(img.convert("RGBA"), orn.filter(ImageFilter.GaussianBlur(1))).convert("RGB")

    # حبيبات
    noise = Image.effect_noise((W // 2, H // 2), 24).resize((W, H)).convert("L")
    img = Image.blend(img, Image.merge("RGB", (noise, noise, noise)), 0.06)
    return img


# ------------------------------------------------------------------ التركيب
def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    path = os.path.join(FONT_DIR, name)
    return ImageFont.truetype(path, size)


def shape(text: str) -> str:
    """لو Pillow من غير raqm، نشكّل العربي يدويًا."""
    if HAVE_RAQM or not arabic_reshaper:
        return text
    return get_display(arabic_reshaper.reshape(text))


def _draw_text(draw, xy, text, font, fill, rtl=True, anchor="ma", spacing=0):
    kw = {}
    if HAVE_RAQM:
        kw = {"direction": "rtl", "language": "ar"} if rtl else {}
    draw.text(xy, text, font=font, fill=fill, anchor=anchor, spacing=spacing, **kw)


def wrap(draw, text: str, font, max_w: int) -> list[str]:
    words = text.split()
    lines, cur = [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        width = draw.textlength(shape(trial), font=font)
        if width <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def fit_title(draw, title: str, max_w: int, max_lines: int = 3, start: int = 132, floor: int = 64):
    size = start
    while size >= floor:
        font = _font("ArefRuqaa-Bold.ttf", size)
        lines = wrap(draw, title, font, max_w)
        if len(lines) <= max_lines:
            return font, lines
        size -= 6
    font = _font("ArefRuqaa-Bold.ttf", floor)
    return font, wrap(draw, title, font, max_w)


def compose(bg: Image.Image, title: str, author: str, tagline: str) -> Image.Image:
    base = bg.convert("RGB")
    # قصّ وتكبير لـ 2:3
    ratio = W / H
    bw, bh = base.size
    if bw / bh > ratio:
        nw = int(bh * ratio)
        base = base.crop(((bw - nw) // 2, 0, (bw + nw) // 2, bh))
    else:
        nh = int(bw / ratio)
        base = base.crop((0, (bh - nh) // 2, bw, (bh + nh) // 2))
    base = base.resize((W, H), Image.LANCZOS)

    canvas = base.convert("RGBA")

    # تظليل علوي وسفلي عشان الكلام يبان
    shade = Image.new("L", (1, H), 0)
    px = shade.load()
    for y in range(H):
        top = max(0.0, (1 - y / (H * 0.50))) ** 1.5
        bottom = max(0.0, (y / H - 0.70) / 0.30) ** 1.6
        px[0, y] = int(min(1.0, 0.86 * top + 0.80 * bottom) * 255)
    shade = shade.resize((W, H))
    canvas = Image.alpha_composite(canvas, Image.merge("RGBA", (Image.new("L", (W, H), 6),) * 3 + (shade,)))

    # فينييت
    vig = Image.new("L", (W, H), 0)
    ImageDraw.Draw(vig).ellipse([-W * 0.35, -H * 0.25, W * 1.35, H * 1.25], fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    dark_v = vig.point(lambda v: int((255 - v) * 0.55))
    canvas = Image.alpha_composite(canvas, Image.merge("RGBA", (Image.new("L", (W, H), 0),) * 3 + (dark_v,)))

    draw = ImageDraw.Draw(canvas)
    max_w = int(W * 0.80)

    # العنوان
    font, lines = fit_title(draw, title, max_w)
    line_h = int(font.size * 1.34)
    y = int(H * 0.115)

    ink = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    idraw = ImageDraw.Draw(ink)
    for i, ln in enumerate(lines):
        _draw_text(idraw, (W // 2, y + i * line_h), ln, font, GOLD + (255,))
    box = ink.getbbox() or (0, y, W, y + line_h)

    glow = ink.filter(ImageFilter.GaussianBlur(14))
    canvas = Image.alpha_composite(canvas, glow)
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 160), (0, 0), ink.split()[3])
    shadow = shadow.filter(ImageFilter.GaussianBlur(2)).transform(
        (W, H), Image.AFFINE, (1, 0, -2, 0, 1, -4))
    canvas = Image.alpha_composite(canvas, shadow)
    canvas = Image.alpha_composite(canvas, ink)
    draw = ImageDraw.Draw(canvas)
    y_after = box[3] + 34

    # فاصل زخرفي
    def divider(cy: int, half: int = 150):
        draw.line([(W // 2 - half, cy), (W // 2 - 18, cy)], fill=GOLD_DARK, width=2)
        draw.line([(W // 2 + 18, cy), (W // 2 + half, cy)], fill=GOLD_DARK, width=2)
        r = 9
        draw.polygon([(W // 2, cy - r), (W // 2 + r, cy), (W // 2, cy + r), (W // 2 - r, cy)], outline=GOLD, width=2)

    divider(y_after)

    # السطر تحت العنوان
    if tagline:
        tf = _font("Amiri-Regular.ttf", 42)
        tlines = wrap(draw, tagline, tf, int(W * 0.74))[:2]
        ty = y_after + 62
        for i, ln in enumerate(tlines):
            _draw_text(draw, (W // 2, ty + i * 54), ln, tf, CREAM + (235,))

    # اسم الكاتب
    if author:
        af = _font("Amiri-Bold.ttf", 52)
        label = author
        ay = int(H * 0.878)
        # هالة خفيفة تحت الاسم عشان يبان
        halo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(halo).ellipse([W // 2 - 330, ay - 90, W // 2 + 330, ay + 70], fill=(0, 0, 0, 90))
        canvas = Image.alpha_composite(canvas, halo.filter(ImageFilter.GaussianBlur(45)))
        draw = ImageDraw.Draw(canvas)
        # زخرفة صغيرة فوق الاسم
        r = 8
        draw.polygon([(W // 2, ay - 78 - r), (W // 2 + r, ay - 78), (W // 2, ay - 78 + r), (W // 2 - r, ay - 78)], outline=GOLD + (230,), width=2)
        draw.line([(W // 2 - 140, ay - 78), (W // 2 - 26, ay - 78)], fill=GOLD_DARK + (220,), width=1)
        draw.line([(W // 2 + 26, ay - 78), (W // 2 + 140, ay - 78)], fill=GOLD_DARK + (220,), width=1)
        _draw_text(draw, (W // 2 + 1, ay - 22 + 2), label, af, (0, 0, 0, 140))
        _draw_text(draw, (W // 2, ay - 22), label, af, CREAM + (245,))

    # إطار ذهبي مزدوج
    m = 46
    draw.rectangle([m, m, W - m, H - m], outline=GOLD_DARK + (200,), width=3)
    draw.rectangle([m + 12, m + 12, W - m - 12, H - m - 12], outline=GOLD + (110,), width=1)
    for cx, cy, sx, sy in ((m, m, 1, 1), (W - m, m, -1, 1), (m, H - m, 1, -1), (W - m, H - m, -1, -1)):
        draw.line([(cx, cy), (cx + sx * 70, cy)], fill=GOLD + (220,), width=3)
        draw.line([(cx, cy), (cx, cy + sy * 70)], fill=GOLD + (220,), width=3)

    # لمعة قطرية خفيفة
    gloss = Image.new("L", (W, H), 0)
    gdr = ImageDraw.Draw(gloss)
    gdr.polygon([(0, int(H * 0.62)), (W, int(H * 0.30)), (W, int(H * 0.44)), (0, int(H * 0.76))], fill=38)
    gloss = gloss.filter(ImageFilter.GaussianBlur(70))
    canvas = Image.alpha_composite(canvas, Image.merge("RGBA", (Image.new("L", (W, H), 255),) * 3 + (gloss,)))

    return canvas.convert("RGB")


# -------------------------------------------------------------------- التشغيل
def make_cover(req: dict, out_path: str, want_ai: bool = True) -> dict:
    title = (req.get("title") or "").strip() or "بلا عنوان"
    author = (req.get("author") or "").strip()
    brief = brief_from_request(req)

    seed = int(hashlib.sha256(title.encode()).hexdigest()[:8], 16)
    bg = None
    how = "procedural"
    if want_ai:
        english = translate_to_english(brief)
        bg = fetch_ai_background(image_prompt(english, brief["scene_ar"]), seed)
        if bg is not None:
            how = "ai+compose"
    if bg is None:
        bg = procedural_background(seed)

    cover = compose(bg, title, author, brief["tagline"])
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    cover.save(out_path, "JPEG", quality=92, optimize=True)
    return {
        "title": title,
        "author": author,
        "tagline": brief["tagline"],
        "how": how,
        "image": out_path,
        "scene_ar": brief["scene_ar"][:200],
    }


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else "-"
    if arg == "-":
        req = json.load(sys.stdin)
    elif os.path.isfile(arg):
        with open(arg, encoding="utf-8") as fh:
            req = json.load(fh)
    else:
        req = json.loads(arg)
    out = sys.argv[2] if len(sys.argv) > 2 else "/tmp/cover-test.jpg"
    info = make_cover(req, out, want_ai=os.environ.get("COVER_AI", "1") != "0")
    print(json.dumps(info, ensure_ascii=False))
