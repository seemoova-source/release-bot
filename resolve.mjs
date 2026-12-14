#!/usr/bin/env node
/** يكتشف chat_id القناة/الشات من رسايل البوت (getUpdates).
 *   node resolve.mjs --token-file /path
 * بيطبع كل شات شافها البوت: النوع، الاسم، والـid.
 * بعد كده حط الـid في apps.json (channel.chat_id) أو استخدمه في --chat.
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const o = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  o[argv[i].slice(2)] = argv[i + 1];
}
const token = fs.readFileSync(o['token-file'], 'utf8').trim();
const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=100`);
const d = await r.json();
if (!d.ok) { console.error('فشل: ' + d.description); process.exit(1); }
const seen = new Map();
for (const u of d.result || []) {
  const m = u.message || u.channel_post || u.edited_channel_post || u.my_chat_member;
  const c = m && (m.chat || (m.chat_id ? { id: m.chat_id } : null));
  if (!c) continue;
  const title = c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '';
  seen.set(c.id, `${c.type}\t${c.id}\t${title}${c.username ? ' @' + c.username : ''}`);
}
if (!seen.size) {
  console.log('البوت لسه ماشافش أي شات.');
  console.log('افتح البوت في تيليجرام واضغط Start، وبعدها شغّل الأمر تاني.');
  console.log('ولو لسه معمول للقناة: ابعت أي رسالة في القناة (البوت مشرف) وشغّله تاني.');
} else {
  console.log('type\tchat_id\ttitle');
  for (const line of seen.values()) console.log(line);
}
