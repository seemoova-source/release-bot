#!/usr/bin/env node
/** ينشر رسايل «كل البرامج» كلها، يثبّت الأولى، ويمسح الرسالة المثبتة القديمة.
 *   node publish-registry.mjs --token-file <path> [--delete 9] [--dry-run]
 * بيحفظ id الرسالة المثبتة في apps.json (channel.pinned_message_id).
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
const o = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  const k = argv[i].slice(2);
  if (k === 'dry-run') { o[k] = true; continue; }
  o[k] = argv[++i];
}

const msgs = JSON.parse(execFileSync('node', ['registry-post.mjs', '--json'], { encoding: 'utf8' }));
if (o['dry-run']) { msgs.forEach((m, i) => console.log(`--- ${i + 1}. ${m.title} (${m.length})\n${m.text}\n`)); process.exit(0); }

const reg = JSON.parse(fs.readFileSync('apps.json', 'utf8'));
const token = fs.readFileSync(o['token-file'], 'utf8').trim();
const chat = o.chat || reg.channel.chat_id || reg.channel.username;

async function call(method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const d = await r.json();
  if (!d.ok) throw new Error(`${method}: ${d.description}`);
  return d.result;
}

const oldPin = o.delete || reg.channel.pinned_message_id;
const ids = [];
for (const m of msgs) {
  const sent = await call('sendMessage', { chat_id: chat, text: m.text, parse_mode: 'HTML', disable_web_page_preview: true });
  ids.push(sent.message_id);
  console.log(`نُشرت: ${m.title} → ${sent.message_id}`);
}
await call('pinChatMessage', { chat_id: chat, message_id: ids[0], disable_notification: true });
console.log(`اتثبتت: ${ids[0]}`);
if (oldPin && !ids.includes(Number(oldPin))) {
  try { await call('deleteMessage', { chat_id: chat, message_id: Number(oldPin) }); console.log(`اتمسحت القديمة: ${oldPin}`); }
  catch (e) { console.log(`مسح القديمة فشل (مش مشكلة): ${e.message}`); }
}
reg.channel.pinned_message_id = ids[0];
fs.writeFileSync('apps.json', JSON.stringify(reg, null, 2));
console.log(JSON.stringify({ ids, pinned: ids[0] }));
