# release-bot — قناة تحديثات برامج حمدي خالد

بوت تيليجرام بينشر كل برنامج وكل تحديث على قناة واحدة، ومع كل إصدار شرح بالعربي المفهوم.

## الملفات

| ملف | وظيفته |
|---|---|
| `apps.json` | سجل كل البرامج والصفحات: الاسم، الإصدار الحالي، اللينكات، الريبو |
| `publish.mjs` | ينشر إصدار واحد برسالة منسّقة (ومعه الملف لو ≤ 45 ميجا) |
| `sync.mjs` | شبكة أمان: يقرأ إصدارات GitHub وينشر أي إصدار لسه ما اتنشرش |
| `registry-post.mjs` | يبني رسالة «كل البرامج» اللي تتثبت في القناة |
| `send-raw.mjs` | يبعت رسالة جاهزة على القناة (إعلان، تحديث رسالة التثبيت) |
| `resolve.mjs` | يكتشف chat_id القناة أو الخاص من رسايل البوت |
| `releases.jsonl` | سجل كل اللي اتنشر (بيمنع التكرار) |

## نشر إصدار جديد

```bash
# ١) هات التوكن في ملف مؤقت (ممنوع طبعه أو كتابته في أي محادثة)
tools vault write-file --name "Telegram bot - Hamdy apps channel" --key password --return-channel app_chat
# بيرجّع مسار ملف زي /home/sandbox/.vault/.../password

# ٢) اكتب نقاط «الجديد» — سطر لكل نقطة
cat > /tmp/notes.txt <<'EOF'
- النسخ التلقائي بقى بيشتغل من غير أي إعداد.
- الأيقونة بقت أوضح على الشاشة الصغيرة.
EOF

# ٣) جرّب الأول (مفيش إرسال)
node publish.mjs --app sarab --version 1.7.72 --notes /tmp/notes.txt --dry-run

# ٤) انشر
node publish.mjs --app sarab --version 1.7.72 --notes /tmp/notes.txt \
  --file /downloads/Sarrab-1.7.72-android.apk \
  --token-file /home/sandbox/.vault/.../password
```

لينك مخصوص بدل الافتراضي: `--link "أندرويد=https://…" --link "ويندوز=https://…"`.
نسخة في الخاص لصاحب المكتبة: `--dm <chat_id>`.

## أول مرة على جهاز جديد (أي agent جديد)

```bash
mkdir -p /workspace/release-bot && cd /workspace/release-bot
for f in apps.json publish.mjs sync.mjs registry-post.mjs send-raw.mjs resolve.mjs releases.jsonl; do
  curl -sSLO "https://raw.githubusercontent.com/seemoova-source/release-bot/main/$f"
done
```

بعدها هات التوكن:
```bash
tools vault write-file --name "Telegram bot - Hamdy apps channel" --key password --return-channel app_chat
```

## اكتشاف القناة

```bash
node resolve.mjs --token-file <token>     # بيطلع chat_id القناة والخاص
```
لو القناة عامة بيوزر، ينفع تحط `@username` مباشرة في `--chat` أو في `apps.json`.

## قاعدة كتابة «الجديد»

- عربي بسيط، من غير أي كلمة تقنية (مش "refactor" ولا "fix overflow").
- ٣ إلى ٥ نقاط، كل نقطة حاجة يحسّها المستخدم لما يفتح البرنامج.
- لو الإصدار مجرد إصلاح: اكتب المشكلة اللي كانت بتحصل وإنها خلصت.
- متكتبش أرقام ملفات ولا أسماء مكوّنات داخلية.

## شبكة الأمان

```bash
node sync.mjs --dry-run --gh-token-file /tmp/gh-pat          # يشوف الجديد
node sync.mjs --token-file <token> --gh-token-file /tmp/gh-pat  # ينشر اللي فات
```
بيشتغل على إصدارات آخر ٣٦ ساعة افتراضيًا (`--since YYYY-MM-DD` يوسّع المدى).
`--seed` يسجّل الإصدارات الحالية كمُنشَرة من غير ما يبعت.

## تحديث السجل

لما يبقى فيه برنامج جديد أو يتغيّر لينك: عدّل `apps.json`، وبعدها
`node registry-post.mjs > welcome.md` وانشرها بـ`send-raw.mjs` وثبّتها (pin) في القناة.

## أمان

- توكن البوت في الـvault بس. ممنوع يظهر في محادثة أو في ريبو أو في لوج.
- الريبو ده عام، فممنوع فيه أي توكن أو رقم سري.

## بوت أغلفة المكتبة (cover-bot)

لما حد يبعت طلب غلاف من مكتبة البرومبتات (زرار «افتح @HamdiAppsbot»)، الرسالة بتوصل البوت: أول سطر `NEWNOVEL` وبعده JSON فيه `author, title, description, prompt, date`. البوت بياخد الطلب، يرد على صاحبه «طلبك وصل»، يبني الغلاف، ويبعتهوله في نفس الشات.

| ملف | وظيفته |
|---|---|
| `cover-bot/bot.py` | يقرا `getUpdates` (الـoffset محفوظ في `state.json` عشان مفيش تكرار)، يرد، يبعت الصورة، ويكتب سطر في `cover-requests.jsonl` |
| `cover-bot/generate.py` | يبني الغلاف: خلفية + عنوان عربي فخم + سطر تحت العنوان + اسم الكاتب + إطار ولمعة |
| `cover-bot/fonts/` | Amiri و Aref Ruqaa (رخصة OFL) |
| `cover-bot/cover-requests.jsonl` | سجل كل طلب: الوقت، صاحب الطلب، الرواية، الحالة، مسار الصورة |
| `covers/` | صور الأغلفة اللي اتبعتت لأصحابها |
| `.github/workflows/cover-bot.yml` | بيشغّل البوت على GitHub كل ٥ دقايق |

### التوليد مجاني بالكامل — صفر فلوس وصفر وحدات

- الخلفية من pollinations.ai: من غير مفتاح ومن غير رصيد. حدوده: صورة واحدة كل ٤٥ ثانية لكل IP، والنسخة المجانية بتحط لوجو صغير تحت الصورة — البوت بيقصّه.
- لو المولّد مش متاح أو وصل للحد، الغلاف يتبني برمجيًا (تدرّج لوني + زخرفة إسلامية + العنوان والإطار).
- مفيش أي خدمة مدفوعة ولا رصيد ولا وحدات في أي مكان.

### تشغيل يدوي

```bash
# ١) هات التوكن في ملف مؤقت (ممنوع طبعه)
tools vault write-file --name "Telegram bot - Hamdy apps channel" --key password --return-channel app_chat

# ٢) جرّب من غير أي إرسال
python3 cover-bot/bot.py --once --token-file <token> --dry-run

# ٣) شغّل بجد
python3 cover-bot/bot.py --once --token-file <token>
```

على GitHub التوكن في Secrets باسم `TELEGRAM_BOT_TOKEN`. ممنوع يتحط في الريبو أو في أي لوج.
