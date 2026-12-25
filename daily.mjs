#!/usr/bin/env node
/**
 * بوست يومي أوتوماتيك من مكتبة حمدي: يختار عمل + فصل، يكتب مقتطف قصير، وينشر لوحده.
 *
 *   node daily.mjs --token-file /path            # ينشر لو المعاد جه ومفيش بوست النهاردة
 *   node daily.mjs --dry-run                     # يبني الرسالة بس، من غير إرسال
 *   node daily.mjs --force --dry-run --index 3    # يشوف بوست رقم ٣ في الدورة
 *   node daily.mjs --check                       # يقول بس: النهاردة اتنشر ولا لسه
 *
 * المعاد واللينك في apps.json تحت daily. السجل في daily.jsonl (بوست واحد كل يوم).
 * نفس الدالة بتنادى من sync.mjs، فالبوست اليومي بيركب على شبكة الأمان اللي كل ٣٠ دقيقة.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, 'apps.json');
const LOG = path.join(HERE, 'daily.jsonl');
const RELEASE_LOG = path.join(HERE, 'releases.jsonl');
const RAW = 'https://raw.githubusercontent.com/seemoova-source/siraj-web/main';

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (['dry-run', 'force', 'check', 'json'].includes(k)) { out[k] = true; continue; }
    out[k] = argv[++i];
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rtl = (lines) => lines.map((l) => '\u200F' + l).join('\n');

function cairoNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date()).reduce((acc, p) => (acc[p.type] = p.value, acc), {});
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function slotMinutes(slot) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(slot || '20:00'));
  if (!m) throw new Error(`معاد غير مفهوم في apps.json: ${slot}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function hasWeeklyDigest(date) {
  if (!fs.existsSync(RELEASE_LOG)) return null;
  for (const line of fs.readFileSync(RELEASE_LOG, 'utf8').split('\n').filter(Boolean)) {
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'weekly-digest' && entry.date === date) return entry;
    } catch { /* ignore malformed ledger line */ }
  }
  return null;
}

function readLedger() {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'release-bot-daily' } });
  if (!res.ok) throw new Error(`تعذر تحميل ${url}: ${res.status}`);
  return res.json();
}

function clean(text) {
  return String(text || '')
    .replace(/[\u2500-\u257F\u2756\u2726\u2756\u25C6\u25C7❖✦•·]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** مقتطف قصير: جُمل كاملة لحد الحد الأقصى، من غير ما يقطع الجملة في نصها. */
function excerpt(text, max = 300) {
  const t = clean(text);
  if (!t) return '';
  const sentences = t.split(/(?<=[.!؟…])\s+/);
  let out = '';
  for (const s of sentences) {
    const next = out ? `${out} ${s}` : s;
    if (next.length > max) break;
    out = next;
  }
  if (!out) {
    // مفيش جملة كاملة بتدخل في الحد (شعر أو سطور قصيرة): نقطع عند آخر مسافة قبل الحد
    const cut = t.slice(0, max);
    const at = cut.lastIndexOf(' ');
    out = (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[،,؛;:.]\s*$/, '');
  }
  if (out.length < t.length) out = out.replace(/[،,؛;:.…]\s*$/, '') + '…';
  return out;
}

/** عنوان الفصل زي ما هو (بيسيب النقطة الوسطانية والنقط). */
function cleanTitle(t) {
  return String(t || '')
    .replace(/[\u2500-\u257F\u2756\u2726\u25C6\u25C7❖✦•]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** نص الفصل من غير سطور العنوان والزخارف، سطور متصلة. */
function bodyText(chapterText) {
  const paras = String(chapterText || '')
    .split(/\n+/)
    .map(clean)
    .filter((p) => p && p.length > 2 && !/^(مقدّمة|مقدمة|خاتمة|الخاتمة|الفصل|فصل|الملخص|ملخص|الإهداء|اهداء|إهداء|الغلاف)\b/.test(p));
  return paras.join(' ');
}

function firstGoodParagraph(chapterText, min = 120) {
  const paras = String(chapterText || '').split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const good = paras.find((p) => clean(p).length >= min && !/^[❖✦─\s]+$/.test(p));
  return good || paras[0] || '';
}

async function works() {
  const [novels, shorts] = await Promise.all([
    getJson(`${RAW}/data/index.json`),
    getJson(`${RAW}/data/short/index.json`),
  ]);
  return [
    ...novels.map((n) => ({ kind: 'novel', key: `n${n.id}`, id: n.id, title: n.title, sub: n.sub })),
    ...shorts.map((s) => ({ kind: 'short', key: s.id, id: s.id, title: s.title, sub: s.sub, genre: s.genre })),
  ];
}

/** يختار العمل والفصل حسب رقم البوست في الدورة: كل يوم عمل جديد، ولما تخلص الأعمال نبدأ فصل تالي. */
export async function pick(index) {
  const list = await works();
  const work = list[index % list.length];
  const round = Math.floor(index / list.length);
  if (work.kind === 'novel') {
    const data = await getJson(`${RAW}/data/n/${String(work.id).padStart(2, '0')}.json`);
    const chapters = (data.chapters || []).filter((c) => !/^(المقدمة|مقدمة|الخاتمة|خاتمة|الملخص|ملخص|الإهداء|إهداء|الغلاف)/.test(clean(c.t)));
    const use = chapters.length ? chapters : (data.chapters || []);
    const ch = use[round % use.length];
    return {
      work, chapter: cleanTitle(ch.t), round,
      text: excerpt(bodyText(ch.x)),
    };
  }
  const data = await getJson(`${RAW}/data/short/${work.id}.json`);
  const chapters = data.chapters || [];
  const ch = chapters[round % Math.max(chapters.length, 1)];
  const text = excerpt(bodyText(ch?.x || '')) || excerpt(clean(data.quote));
  return {
    work, chapter: ch ? cleanTitle(ch.t) : '', round,
    text,
  };
}

export function buildMessage(item, libraryUrl) {
  const head = item.work.kind === 'novel' ? 'من رواياتي' : 'من قصصي القصيرة';
  const lines = [
    `📖 <b>${esc(item.work.title)}</b>`,
    item.chapter ? `✍️ ${esc(item.chapter)}` : `✍️ ${esc(item.work.sub || head)}`,
    '━━━━━━━━━━━━━━',
    esc(item.text),
    '━━━━━━━━━━━━━━',
    `اقرأها كاملة: ${libraryUrl}`,
    'من إنشاء حمدي خالد · مكتبة السراج',
  ];
  return rtl(lines);
}

async function send(token, chat, text) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  const d = await res.json();
  if (!d.ok) throw new Error(d.description || String(res.status));
  return d.result;
}

/**
 * البوست اليومي. بترجع {status} واحدة من: posted | skipped-before-slot | skipped-already | skipped-weekly-digest | dry-run | check
 * o: {tokenFile, chat, dryRun, force, index, check}
 */
export async function runDaily(o = {}) {
  const reg = JSON.parse(fs.readFileSync(APPS, 'utf8'));
  const cfg = reg.daily || {};
  const slot = cfg.slot || '20:00';
  const libraryUrl = cfg.library_url || 'https://seemoova-source.github.io/siraj-web/reading/';
  const chat = o.chat || cfg.chat_id || reg.channel.chat_id || reg.channel.username;
  const now = cairoNow();
  const ledger = readLedger();
  const today = ledger.find((e) => e.date === now.date);
  const weeklyDigest = hasWeeklyDigest(now.date);

  if (weeklyDigest) return { status: 'skipped-weekly-digest', date: now.date, slot, digest: weeklyDigest };
  if (o.check) {
    return { status: today ? 'skipped-already' : 'check', date: now.date, slot, posted: today || null, total: ledger.length };
  }
  if (today && !o.force) return { status: 'skipped-already', date: now.date, slot, posted: today };
  if (!o.force && !o.dryRun && now.minutes < slotMinutes(slot)) return { status: 'skipped-before-slot', date: now.date, slot };

  const index = o.index != null ? Number(o.index) : ledger.length;
  const item = await pick(index);
  const text = buildMessage(item, libraryUrl);
  if (text.length > 3800) throw new Error(`الرسالة طويلة (${text.length} حرف)`);
  if (o.dryRun) return { status: 'dry-run', date: now.date, index, item, text };

  if (!o.tokenFile) throw new Error('مفيش توكن: --token-file');
  const token = fs.readFileSync(o.tokenFile, 'utf8').trim();
  if (!token) throw new Error('ملف التوكن فاضي');
  const sent = await send(token, chat, text);
  const entry = {
    ts: new Date().toISOString(), date: now.date, index,
    work: item.work.key, title: item.work.title, chapter: item.chapter,
    chat: String(chat), message_id: sent.message_id,
  };
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
  return { status: 'posted', date: now.date, index, item, message_id: sent.message_id, chat: String(chat) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const o = parseArgs(process.argv.slice(2));
  runDaily({ tokenFile: o['token-file'], chat: o.chat, dryRun: !!o['dry-run'], force: !!o.force, index: o.index, check: !!o.check })
    .then((r) => {
      if (o.json) { console.log(JSON.stringify(r, null, 2)); return; }
      if (r.status === 'dry-run') { console.log(r.text); return; }
      if (r.status === 'check') { console.log(`مفيش بوست النهاردة (${r.date}) · المعاد ${r.slot} · إجمالي المنشور ${r.total}`); return; }
      if (r.status === 'skipped-already') { console.log(`بوست النهاردة (${r.date}) اتنشر خلاص — message_id=${r.posted.message_id}`); return; }
      if (r.status === 'skipped-weekly-digest') { console.log(`ملخص الأسبوع اتنشر النهاردة (${r.date}) — مفيش مقتطف يومي`); return; }
      if (r.status === 'skipped-before-slot') { console.log(`لسه بدري على المعاد (${r.slot}) — النهاردة ${r.date}`); return; }
      console.log(`[posted] ${r.item.work.title} — ${r.item.chapter} → ${r.chat} (${r.message_id})`);
    })
    .catch((e) => { console.error('فشل: ' + e.message); process.exit(1); });
}
