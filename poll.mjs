#!/usr/bin/env node
/**
 * تصويت على الأغلفة: ينزّل غلافين ويخلي المتابعين يختاروا.
 *
 *   node poll.mjs --a covers/01.webp --b covers/02.webp --label-a "وادي السراج" --label-b "حكاية نوح والهدهد" --token-file /path
 *   node poll.mjs --a https://… --b https://… --question "أنهي غلاف أحسن؟" --dry-run
 *
 * الخيارات:
 *   --a, --b            ملف صورة أو لينك للغلافين (إلزامي)
 *   --label-a/--label-b اسم يظهر تحت كل غلاف (اختياري)
 *   --question          سؤال التصويت (افتراضي: «أنهي غلاف أحسن؟»)
 *   --caption           سطر فوق الصورتين (اختياري)
 *   --chat              الوجهة (افتراضي: القناة في apps.json)
 *   --token-file        ملف فيه توكن البوت
 *   --dry-run           يبني الرسالة بس
 *   --json              يطبع النتيجة JSON
 *
 * السجل في polls.jsonl، وكل تصويت بيتسجل بـ message_id بتاعه.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, 'apps.json');
const LOG = path.join(HERE, 'polls.jsonl');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (['dry-run', 'json'].includes(k)) { out[k] = true; continue; }
    out[k] = argv[++i];
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rtl = (lines) => lines.map((l) => '\u200F' + l).join('\n');

async function api(token, method, payload, form) {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const res = await fetch(url, form
    ? { method: 'POST', body: form }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description || res.status}`);
  return data.result;
}

function isUrl(s) { return /^https?:\/\//i.test(String(s)); }

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.a || !o.b) { console.error('لازم --a و --b (غلافين)'); process.exit(2); }
  const reg = JSON.parse(fs.readFileSync(APPS, 'utf8'));
  const chat = o.chat || reg.channel.chat_id || reg.channel.username;
  const question = o.question || 'أنهي غلاف أحسن؟';
  const labelA = o['label-a'] || 'الغلاف الأول';
  const labelB = o['label-b'] || 'الغلاف الثاني';
  const caption = o.caption || 'اختار الغلاف اللي يجذبك أكتر — التصويت تحت 👇';

  const albumCaption = rtl([`🎨 ${esc(caption)}`]);
  const plan = { chat: String(chat), question, options: [labelA, labelB], caption: albumCaption, a: o.a, b: o.b };

  if (o['dry-run']) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  if (!o['token-file']) throw new Error('مفيش توكن: --token-file');
  const token = fs.readFileSync(o['token-file'], 'utf8').trim();
  if (!token) throw new Error('ملف التوكن فاضي');

  // ١) الألبوم: الصورتين مع بعض
  const form = new FormData();
  form.append('chat_id', String(chat));
  const media = [];
  for (const [i, src] of [o.a, o.b].entries()) {
    const label = i === 0 ? labelA : labelB;
    const item = { type: 'photo', caption: rtl([`${i === 0 ? '١' : '٢'} — ${esc(label)}`]), parse_mode: 'HTML' };
    if (i === 0) { item.caption = albumCaption + '\n' + item.caption; }
    if (isUrl(src)) {
      item.media = src;
    } else {
      if (!fs.existsSync(src)) throw new Error(`مفيش ملف: ${src}`);
      const field = `photo${i}`;
      form.append(field, new Blob([fs.readFileSync(src)]), path.basename(src));
      item.media = `attach://${field}`;
    }
    media.push(item);
  }
  form.append('media', JSON.stringify(media));
  const album = await api(token, 'sendMediaGroup', null, form);

  // ٢) التصويت نفسه
  const poll = await api(token, 'sendPoll', {
    chat_id: chat,
    question,
    options: [labelA, labelB],
    is_anonymous: true,
    allows_multiple_answers: false,
  });

  const entry = {
    ts: new Date().toISOString(), chat: String(chat), question,
    options: [labelA, labelB],
    album_message_ids: album.map((m) => m.message_id),
    poll_message_id: poll.message_id,
    images: [o.a, o.b],
  };
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
  if (o.json) console.log(JSON.stringify(entry, null, 2));
  else console.log(`[poll] ${chat} — poll_message_id=${poll.message_id} · album=${entry.album_message_ids.join(',')}`);
}

main().catch((e) => { console.error('فشل: ' + e.message); process.exit(1); });
