#!/usr/bin/env node
/** يبني رسالة «كل البرامج» من apps.json — تتثبت (pin) في القناة وتتحدّث كل فترة.
 *   node registry-post.mjs > welcome.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'apps.json'), 'utf8'));
const LABEL = { android: 'أندرويد', windows: 'ويندوز', web: 'ويب', pwa: 'تتثبت على التليفون' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const out = [];
out.push('📚 <b>كل برامج وصفحات حمدي خالد</b>');
out.push('كل تحديث بينزل هنا بشرحه. الرسالة دي بتتحدّث لما يبقى فيه جديد.');
out.push('');
for (const a of reg.apps) {
  const plats = (a.platforms || []).map((p) => LABEL[p] || p).join(' + ');
  out.push(`<b>${esc(a.name_ar)}</b>${a.version ? ' — ' + esc(a.version) : ''}  ·  ${plats}`);
  for (const [k, url] of Object.entries(a.links || {})) {
    const label = k === 'releases' ? 'كل النسخ' : (LABEL[k] || k);
    out.push(`  • ${label}: ${url}`);
  }
  out.push('');
}
out.push('من إنشاء حمدي خالد');
console.log(out.map((l) => '\u200F' + l).join('\n'));
