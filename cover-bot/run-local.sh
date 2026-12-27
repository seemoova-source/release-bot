#!/usr/bin/env bash
# تشغيل بوت أغلفة المكتبة من عندنا (من غير ما نستنى جدولة GitHub).
# بيقرا طلبات NEWNOVEL من @HamdiAppsbot، يرد على صاحب الطلب، يبني الغلاف، يبعته،
# وبعدين يحفظ الحالة والسجل والصور في ريبو release-bot عن طريق save.py.
#
# الاستخدام:
#   TELEGRAM_TOKEN_FILE=/path/to/token GH_PAT_FILE=/path/to/pat ./run-local.sh
#
# مفيش أي سر جوه الملف ده. التوكن والـPAT بيتقروا من ملفات بره الريبو.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
cd "$REPO"

# مين مسموح له بالأوامر الشخصية: حمدي بس. البوت fail-closed لو المتغير مش متحمّل.
export BOT_OWNER_IDS="${BOT_OWNER_IDS:-452861563}"

TELEGRAM_TOKEN_FILE="${TELEGRAM_TOKEN_FILE:-/home/sandbox/.vault/telegram-bot-hamdy-apps-channel-16fe84/password}"
GH_PAT_FILE="${GH_PAT_FILE:-/home/sandbox/.vault/github-pat-seemoova-source-repo-workflow-958806/password}"
REMOTE="${REMOTE:-origin}"
BRANCH="${BRANCH:-main}"

if [ ! -f "$TELEGRAM_TOKEN_FILE" ]; then
  echo "مفيش ملف توكن في: $TELEGRAM_TOKEN_FILE" >&2
  echo "هاته بـ: tools vault write-file --name \"Telegram bot - Hamdy apps channel\" --key password --return-channel app_chat" >&2
  exit 2
fi

# آخر نسخة من الريبو قبل أي حساب للسجل، من غير hard reset يمسح شغل الدورة
git pull --ff-only "$REMOTE" "$BRANCH"

wc -c < cover-bot/cover-requests.jsonl > /tmp/cover-log-size 2>/dev/null || echo 0 > /tmp/cover-log-size

# تحقق إن المالك متقراي فعلًا — لو مش موجود، البوت هيرفض كل الأوامر الشخصية (fail-closed)
if [ -z "${BOT_OWNER_IDS:-}" ]; then
  echo "خطأ: BOT_OWNER_IDS فاضي — الأوامر الشخصية هتتقفل. مش هكمّل." >&2
  exit 3
fi
echo "BOT_OWNER_IDS محمّل (${#BOT_OWNER_IDS} رقم/حروف)"

python3 cover-bot/bot.py --once --token-file "$TELEGRAM_TOKEN_FILE"

# الحفظ في الريبو محتاج صلاحية دفع؛ لو مش موجودة بنكمّل من غير ما نوقف البوت
if [ -f "$GH_PAT_FILE" ]; then
  PAT="$(cat "$GH_PAT_FILE")"
  export GIT_CONFIG_COUNT=1
  export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
  export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $(printf 'x:%s' "$PAT" | base64 -w0)"
  python3 cover-bot/save.py --log-before "$(cat /tmp/cover-log-size)" \
    --message "cover-bot: run $(date -u +%FT%TZ)"
else
  echo "تحذير: مفيش PAT للحفظ — الأغلفة اتبعتت بس الحالة مش هتتحفظ في الريبو." >&2
fi

# ─────────────────────────────────────────────────────────────
# مزامنة قناة الإصدارات + البوست اليومي على نفس الدورة.
# مهم: بعد save.py (بيحدّث الريبو بـpull --ff-only)، وفشلها مايوقفش بوت الأغلفة أبدًا.
if command -v node >/dev/null 2>&1; then
  # App-specific sync hold: keep maqam-al-harf paused until explicitly cleared.
  # This affects only channel sync; the cover-request poller above keeps running.
  SYNC_EXCLUDED_APPS=(
    "maqam-al-harf"
  )
  SYNC_ARGS=()
  for app_id in "${SYNC_EXCLUDED_APPS[@]}"; do
    SYNC_ARGS+=(--exclude-app "$app_id")
  done
  if node sync.mjs --token-file "$TELEGRAM_TOKEN_FILE" --gh-token-file "$GH_PAT_FILE" "${SYNC_ARGS[@]}"; then
    if [ -n "$(git status --porcelain -- releases.jsonl daily.jsonl polls.jsonl)" ]; then
      git add releases.jsonl daily.jsonl polls.jsonl
      if git commit -q -m "channel-sync: $(date -u +%FT%TZ)"; then
        git push -q "$REMOTE" HEAD:"$BRANCH" \
          || echo "تحذير: فشل دفع سجل القناة — الدورة الجاية هتحاول تاني" >&2
      fi
    fi
  else
    echo "تحذير: sync.mjs فشل — القناة مش هتتزامن في الدورة دي (بوت الأغلفة كمّل عادي)" >&2
  fi
else
  echo "تحذير: node مش موجود على الـrunner — مزامنة القناة متخطية" >&2
fi
