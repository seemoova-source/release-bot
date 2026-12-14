#!/usr/bin/env node
/** يبعت رسالة جاهزة (HTML) على القناة — للرسائل اللي مش إصدار، زي رسالة «كل البرامج».
 *   node send-raw.mjs --file welcome.md --token-file /path [--chat @name] [--dm id] [--dry-run]
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const o = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2);
  if (k === 'dry-run') { o[k] = true; continue; }
  o[k] = argv[++i];
}
const text = fs.readFileSync(o.file, 'utf8').trim();
if (text.length > 4000) { console.error(`الرسالة طويلة: ${text.length} حرف (الحد 4096)`); process.exit(2); }
if (o['dry-run']) { console.log(text); console.log(`\n[${text.length} حرف]`); process.exit(0); }
const token = fs.readFileSync(o['token-file'], 'utf8').trim();
async function send(chat) {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: false }),
  });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || r.status);
  return d.result;
}
const reg = JSON.parse(fs.readFileSync('apps.json', 'utf8'));
const chat = o.chat || reg.channel.chat_id || reg.channel.username;
const sent = await send(chat);
if (o.dm) await send(o.dm);
console.log(`اتبعت لـ ${chat} — message_id=${sent.message_id}`);
