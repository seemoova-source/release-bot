#!/usr/bin/env node
/** يبني رسايل «كل البرامج» من apps.json — اسم + نبذة + لينكات، مقسّمة على رسايل.
 *   node registry-post.mjs          → يطبع الرسايل مفصولة بسطر  ===
 *   node registry-post.mjs --json   → يطبع مصفوفة JSON [{title, text, length}]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'apps.json'), 'utf8'));
const LABEL = { android: 'أندرويد', windows: 'ويندوز', web: 'ويب', pwa: 'تتثبت على التليفون' };
const RLM = '\u200F';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LIMIT = 3900;

const GROUPS = [
  { key: 'core', title: '📖 المكتبة والقراءة' },
  { key: 'apps', title: '🧩 البرامج' },
  { key: 'web', title: '🎮 الألعاب والمواقع' },
];

function block(a) {
  const out = [];
  const plats = (a.platforms || []).map((p) => LABEL[p] || p).join(' + ');
  out.push(`<b>${esc(a.name_ar)}</b>${a.version ? ' — ' + esc(a.version) : ''} · ${plats}`);
  if (a.blurb) out.push(esc(a.blurb));
  for (const [k, url] of Object.entries(a.links || {})) {
    const label = k === 'releases' ? 'كل النسخ' : (LABEL[k] || k);
    out.push(`• ${label}: ${url}`);
  }
  out.push('');
  return out;
}

function chunk(lines) {
  const parts = [];
  let cur = [];
  let len = 0;
  for (const l of lines) {
    if (len + l.length + 2 > LIMIT && cur.length) { parts.push(cur); cur = []; len = 0; }
    cur.push(l); len += l.length + 2;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

const msgs = [];
GROUPS.forEach((g, gi) => {
  const apps = reg.apps.filter((a) => (a.group || 'apps') === g.key);
  if (!apps.length) return;
  const header = [
    `${RLM}<b>${g.title}</b>`,
    `${RLM}كل برامج وصفحات حمدي خالد — الجزء ${gi + 1} من ${GROUPS.length}`,
    `${RLM}كل تحديث بينزل هنا بشرحه.`,
    '',
  ];
  const lines = apps.flatMap(block);
  const parts = chunk(lines);
  parts.forEach((p, pi) => {
    const body = [...header];
    if (parts.length > 1) body.push(`${RLM}(تكملة ${pi + 1}/${parts.length})`, '');
    const text = [...body, ...p].map((l) => (l.startsWith(RLM) ? l : RLM + l)).join('\n');
    msgs.push({ title: g.title + (parts.length > 1 ? ` ${pi + 1}` : ''), text, length: text.length });
  });
});
const last = msgs[msgs.length - 1];
last.text += `\n${RLM}من إنشاء حمدي خالد`;

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(msgs, null, 2));
} else {
  msgs.forEach((m, i) => {
    if (i) console.log('\n===\n');
    console.log(m.text);
  });
}
