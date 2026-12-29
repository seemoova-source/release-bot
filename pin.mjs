#!/usr/bin/env node
/** يثبّت رسالة في القناة (أو يشيل التثبيت).
 *   node pin.mjs --id 140 --token-file /tmp/tg
 *   node pin.mjs --id 140 --token-file /tmp/tg --unpin
 */
import fs from 'node:fs';
const argv = process.argv.slice(2);
const o = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2);
  if (k === 'unpin') { o[k] = true; continue; }
  o[k] = argv[++i];
}
if (!o.id) { console.error('لازم --id'); process.exit(2); }
const reg = JSON.parse(fs.readFileSync(new URL('./apps.json', import.meta.url), 'utf8'));
const chat = o.chat || reg.channel.chat_id;
const token = fs.readFileSync(o['token-file'], 'utf8').trim();
const method = o.unpin ? 'unpinChatMessage' : 'pinChatMessage';
const body = { chat_id: chat, message_id: Number(o.id) };
if (!o.unpin) body.disable_notification = true;
const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const d = await r.json();
if (!d.ok) { console.error(d.description || r.status); process.exit(1); }
console.log(`${method} ok — ${chat} / ${o.id}`);
