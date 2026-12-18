#!/usr/bin/env node
/**
 * نشر إصدار جديد على قناة/بوت تيليجرام.
 *
 *   node publish.mjs --app sarab --version 1.7.72 --notes notes.txt [options]
 *
 * الخيارات:
 *   --app <id>            معرّف البرنامج من apps.json (إلزامي)
 *   --version <v>         رقم الإصدار كما يظهر للناس (إلزامي)
 *   --notes <file|->      ملف نصي فيه نقاط «الجديد» (سطر لكل نقطة، تبدأ بـ - أو • أو نص عادي)
 *   --title <text>        عنوان مختصر للإصدار يوضع بعد اسم البرنامج (اختياري)
 *   --link <label=url>    لينك تحميل إضافي (يتكرر) — مثال: --link "أندرويد=https://…"
 *   --file <path>         ملف يرفق مع الرسالة إن كان ≤ 45MB (يتكرر)
 *   --chat <@user|id>     الوجهة (افتراضي: القناة المسجلة في apps.json)
 *   --dm <chat_id>        يبعت نسخة في الخاص لصاحب المكتبة (اختياري)
 *   --token-file <path>   ملف فيه توكن البوت (من tools vault write-file)
 *   --date <YYYY-MM-DD>   تاريخ الإصدار (افتراضي: النهاردة)
 *   --dry-run             يطبع الرسالة فقط بدون أي إرسال
 *   --json                يطبع نتيجة الإرسال JSON
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, 'apps.json');
const LOG = path.join(HERE, 'releases.jsonl');
const MAX_UPLOAD = 45 * 1024 * 1024;

function parseArgs(argv) {
  const out = { link: [], file: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (['dry-run', 'json'].includes(k)) { out[k] = true; continue; }
    const v = argv[++i];
    if (k === 'link' || k === 'file') out[k].push(v);
    else out[k] = v;
  }
  return out;
}

function readNotes(src) {
  let raw;
  if (!src || src === '-') raw = fs.readFileSync(0, 'utf8');
  else raw = fs.readFileSync(src, 'utf8');
  return raw
    .split('\n')
    .map((l) => l.replace(/^\s*[-*•·]\s*/, '').trim())
    .filter(Boolean);
}

function arabicDate(iso) {
  const d = iso ? new Date(iso + 'T12:00:00Z') : new Date();
  return new Intl.DateTimeFormat('ar-EG', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Cairo',
  }).format(d);
}

const PLATFORM_LABEL = {
  android: 'أندرويد', windows: 'ويندوز', web: 'الويب', pwa: 'الويب (تتثبت على التليفون)',
};

function buildMessage(app, o) {
  const lines = [];
  const head = o.title ? `${app.name_ar} — ${o.title}` : app.name_ar;
  lines.push(`🆕 <b>${esc(head)}</b>`);
  lines.push(`🔖 الإصدار <b>${esc(o.version)}</b> · ${arabicDate(o.date)}`);
  lines.push('━━━━━━━━━━━━━━');
  lines.push('<b>الجديد في النسخة دي:</b>');
  for (const n of o.bullets) lines.push(`• ${esc(n)}`);
  const links = [...(o.link || [])];
  if (!links.length) {
    for (const [k, url] of Object.entries(app.links || {})) {
      if (k === 'releases') continue;
      links.push(`${PLATFORM_LABEL[k] || k}=${url}`);
    }
    if (app.links && app.links.releases) links.push(`كل النسخ=${app.links.releases}`);
  }
  if (links.length) {
    lines.push('━━━━━━━━━━━━━━');
    lines.push('<b>التحميل:</b>');
    for (const l of links) {
      const i = l.indexOf('=');
      const label = i > 0 ? l.slice(0, i) : 'تحميل';
      const url = i > 0 ? l.slice(i + 1) : l;
      lines.push(`• ${esc(label)}: ${url}`);
    }
  }
  const big = (o.files || []).filter((f) => fs.existsSync(f) && fs.statSync(f).size > MAX_UPLOAD);
  for (const f of big) {
    lines.push(`• الملف كبير على تيليجرام (${Math.round(fs.statSync(f).size / 1048576)} ميجا) — نزّله من اللينك فوق.`);
  }
  lines.push('━━━━━━━━━━━━━━');
  lines.push('من إنشاء حمدي خالد · تحديثات كل البرامج');
  return lines.map((l) => '\u200F' + l).join('\n');
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** زرار التحميل المباشر: أول لينك في البوست، ومن غير تكرار. */
function primaryLink(app, o) {
  const first = (o.link || [])[0];
  if (first) return first.includes('=') ? first.slice(first.indexOf('=') + 1) : first;
  for (const [k, url] of Object.entries(app.links || {})) {
    if (k === 'releases') continue;
    if (url) return url;
  }
  return (app.links && app.links.releases) || '';
}

/** لو اللينك صفحة إصدارات، ندوّر على ملف آخر إصدار عشان الزرار ينزّل على طول. */
async function resolveAsset(url, ghTokenFile) {
  if (!ghTokenFile || !/\/releases\/?$/i.test(url)) return url;
  const m = /github\.com\/([^/]+\/[^/]+)\/releases/i.exec(url);
  if (!m) return url;
  const token = fs.readFileSync(ghTokenFile, 'utf8').trim();
  if (!token) return url;
  const res = await fetch(`https://api.github.com/repos/${m[1]}/releases?per_page=5`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'release-bot' },
  });
  if (!res.ok) return url;
  const rels = await res.json();
  const rel = (Array.isArray(rels) ? rels : []).find((r) => !r.draft && !r.prerelease && r.assets?.length);
  return rel?.assets?.[0]?.browser_download_url || url;
}

function downloadButton(url) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const isRelease = /\/releases/i.test(url);
  return { inline_keyboard: [[{ text: isRelease ? '⬇️ نزّل آخر نسخة' : '🌐 افتح الصفحة', url }]] };
}

function alreadyPosted(appId, version) {
  if (!fs.existsSync(LOG)) return false;
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).some((line) => {
    try {
      const entry = JSON.parse(line);
      return !entry.obsolete && entry.app === appId && entry.version === version;
    } catch { return false; }
  });
}

function getToken(o) {
  if (o['token-file']) {
    const t = fs.readFileSync(o['token-file'], 'utf8').trim();
    if (!t) throw new Error('ملف التوكن فاضي');
    return t;
  }
  if (process.env.TG_BOT_TOKEN) return process.env.TG_BOT_TOKEN.trim();
  throw new Error('مفيش توكن: استخدم --token-file أو TG_BOT_TOKEN');
}

async function api(token, method, payload, form) {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const res = await fetch(url, form
    ? { method: 'POST', body: form }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description || res.status}`);
  return data.result;
}

async function sendMessage(token, chat, text, extra = {}) {
  return api(token, 'sendMessage', {
    chat_id: chat,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra,
  });
}

async function sendFile(token, chat, file) {
  const buf = fs.readFileSync(file);
  const form = new FormData();
  form.append('chat_id', String(chat));
  form.append('document', new Blob([buf]), path.basename(file));
  return api(token, 'sendDocument', null, form);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.app || !o.version) {
    console.error('لازم --app و --version');
    process.exit(2);
  }
  const reg = JSON.parse(fs.readFileSync(APPS, 'utf8'));
  const app = reg.apps.find((a) => a.id === o.app);
  if (!app) {
    console.error(`مفيش برنامج بالمعرّف: ${o.app}`);
    console.error('المتاح: ' + reg.apps.map((a) => a.id).join(', '));
    process.exit(2);
  }
  o.bullets = readNotes(o.notes);
  if (!o.bullets.length) {
    console.error('مفيش نقاط «الجديد» — ابعت --notes بملف فيه سطر لكل نقطة');
    process.exit(2);
  }
  o.files = o.file.filter((f) => fs.existsSync(f));
  const text = buildMessage(app, o);
  if (text.length > 4000) {
    console.error(`الرسالة طويلة (${text.length} حرف) — قلّل النقاط أو ارفع التفاصيل على لينك.`);
    process.exit(2);
  }
  const buttonUrl = o['no-button'] ? '' : await resolveAsset(primaryLink(app, o), o['gh-token-file']);
  const button = o['no-button'] ? null : downloadButton(buttonUrl);
  if (o['dry-run']) {
    console.log(text);
    if (button) console.log('\n[زرار] ' + JSON.stringify(button.inline_keyboard[0][0], null, 0));
    return;
  }
  if (alreadyPosted(app.id, o.version)) {
    throw new Error(`الإصدار ${app.id}@${o.version} مسجل كمنشور بالفعل؛ تم إلغاء الإرسال لمنع التكرار.`);
  }
  const token = getToken(o);
  const chat = o.chat || reg.channel.chat_id || reg.channel.username;
  if (!chat) throw new Error('مفيش وجهة: حدّد --chat أو املأ channel.chat_id في apps.json');
  const sent = await sendMessage(token, chat, text, button ? { reply_markup: button } : {});
  for (const f of o.files) {
    if (fs.statSync(f).size > MAX_UPLOAD) continue;
    await sendFile(token, chat, f);
  }
  if (o.dm) await sendMessage(token, o.dm, text);
  const entry = {
    ts: new Date().toISOString(),
    app: app.id,
    name: app.name_ar,
    version: o.version,
    title: o.title || '',
    chat: String(chat),
    message_id: sent.message_id,
    links: o.link,
    files: o.files.map((f) => path.basename(f)),
  };
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
  if (o.json) console.log(JSON.stringify(entry, null, 2));
  else console.log(`اتبعت لـ ${chat} — message_id=${sent.message_id}`);
}

main().catch((e) => {
  console.error('فشل: ' + e.message);
  process.exit(1);
});
