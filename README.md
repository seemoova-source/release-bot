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

بوت يستقبل طلبات الأغلفة من مكتبة البرومبتات (`NEWNOVEL` على @HamdiAppsbot)، يرد على صاحب الطلب، يبني الغلاف مجانًا، ويبعتهوله في نفس الشات — ويحفظ كل طلب في `cover-bot/cover-requests.jsonl`.

كل التفاصيل (الملفات، طريقة التوليد المجانية وحدودها، والتشغيل من GitHub أو من أي agent) في: **[cover-bot/README.md](cover-bot/README.md)**

## البوست اليومي من المكتبة (`daily.mjs`)

بوست واحد كل يوم: يختار عمل من مكتبة حمدي (١١ رواية + ١٠٥ قصة)، يكتب مقتطف قصير من فصل، وينزل مع لينك المكتبة.

- المعاد في `apps.json` تحت `daily.slot` (حاليًا **٨ بالليل** بتوقيت القاهرة)، واللينك في `daily.library_url`.
- السجل في `daily.jsonl`: بوست واحد كل يوم، ومفيش تكرار لنفس الفصل.
- الدورة: كل يوم عمل جديد بالترتيب؛ ولما تخلص الـ١١٦ عمل، نبدأ الفصل التالي من الأول.
- بيشتغل من جوه `sync.mjs` نفسه، يعني بيركب على شبكة الأمان اللي كل ٣٠ دقيقة — مفيش نظام تاني بيتشغّل لوحده.

```bash
node daily.mjs --check          # النهاردة اتنشر ولا لسه
node daily.mjs --dry-run        # الرسالة زي ما هتنزل
node daily.mjs --force          # ينشر دلوقتي بغض النظر عن المعاد
node daily.mjs --token-file <token>
```

## تصويت على الأغلفة (`poll.mjs`)

بينزّل غلافين في ألبوم واحد وبعدهم تصويت، عشان المتابعين يختاروا.

```bash
node poll.mjs --a covers/01.webp --b covers/11.webp \
  --label-a "وادي السراج" --label-b "حكاية نوح والهدهد" \
  --question "أنهي غلاف يجذبك أكتر؟" --token-file <token>
```
`--a` و `--b` يقبلوا ملف أو لينك. السجل في `polls.jsonl`.

## زرار التحميل المباشر

كل بوست إصدار فيه زرار واحد تحت الرسالة:

- إصدار بملف → الزرار بينزّل الملف على طول (`browser_download_url`).
- صفحة ويب → الزرار بيفتح الصفحة.

الزرار بيتحط في `sync.mjs` (شبكة الأمان) و`publish.mjs` (النشر اليدوي). لو اللينك صفحة إصدارات، `publish.mjs` بيدوّر على ملف آخر إصدار بـ`--gh-token-file` ويحط الزرار عليه. لإيقافه: `--no-button`.

## مين اللي بيشغّل المزامنة (مهم)

النشر على القناة بيشتغل من مسارين، والاتنين بينادوا نفس `sync.mjs`:

1. **GitHub Actions** — `.github/workflows/channel.yml`:
   - `schedule: */30 * * * *` (الجدولة ساكتة في الريبو ده لحد دلوقتي، فمتعتمدش عليها لوحدها).
   - `push` على `main` — أي دفع بيشغّل مزامنة، وده اللي بيشتغل فعليًا.
   - `workflow_dispatch` للتشغيل اليدوي.
2. **الـrunner المحلي** — `cover-bot/run-local.sh` بينفّذ `sync.mjs` بعد `save.py` في كل دورة (كل ١٥ دقيقة). ده المسار اللي بيضمن البوست اليومي في معاده.

في الحالتين السجل (`releases.jsonl` و`daily.jsonl` و`polls.jsonl`) لازم يتعمل له commit وpush بعد كل دورة، وإلا الدورة الجاية هتعتبر الإصدار مش منشور وتكرره.
