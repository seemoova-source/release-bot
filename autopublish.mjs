#!/usr/bin/env node
/**
 * ينشر كل إصدار جديد على القناة أول ما ينزل، من غير انتظار ملخص الجمعة.
 *   node autopublish.mjs --dry-run --gh-token-file /tmp/gh-token
 *   node autopublish.mjs --token-file /tmp/tg-token --gh-token-file /tmp/gh-token
 *   node autopublish.mjs --seed --gh-token-file /tmp/gh-token      # يسجّل اللي موجود من غير إرسال
 *
 * القواعد:
 * - أحدث إصدار لكل برنامج من apps.json (kind=app وله repo).
 * - يتخطى المُسجّل في releases.jsonl، والـprerelease/draft، وأي إصدار مكتوب في وصفه إنه اختبار داخلي.
 * - الرسالة بتتبني بنفس publish.mjs (نفس الشكل والزرار) واللوج بيتكتب هناك.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REG = JSON.parse(fs.readFileSync(path.join(HERE, 'apps.json'), 'utf8'));
const LOG = path.join(HERE, 'releases.jsonl');

const argv = process.argv.slice(2);
const o = { max: 5 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2);
  if (['dry-run', 'seed'].includes(k)) { o[k] = true; continue; }
  o[k] = argv[++i];
}

const INTERNAL = ['اختبار داخلي', 'اختبار داخلية', 'مش للعرض', 'مش منشورة على القناة', 'نسخة اختبار'];
const logText = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
const published = new Set();
for (const line of logText.split('\n').filter(Boolean)) {
  try { const e = JSON.parse(line); if (!e.obsolete) published.add(`${e.app}@${e.version}`); } catch {}
}

const token = o['gh-token-file'] ? fs.readFileSync(o['gh-token-file'], 'utf8').trim() : '';
async function gh(url) {
  const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'release-bot', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!r.ok) throw new Error(`GitHub ${r.status} على ${url}`);
  return r.json();
}

function versionOf(app, tag) {
  const t = String(tag || '');
  return app.tag_prefix && t.startsWith(app.tag_prefix) ? t.slice(app.tag_prefix.length) : t.replace(/^v/, '');
}

function notesFrom(release) {
  const body = String(release.body || '');
  const bullets = body.split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[-*•]\s+/.test(l))
    .map((l) => l.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim())
    .filter((l) => l && !/^(https?:\/\/|sha256|APK|EXE)/i.test(l));
  const picked = bullets.slice(0, 5);
  if (picked.length) return picked;
  const first = body.split('\n').map((l) => l.trim()).filter(Boolean).find((l) => !/^#/.test(l)) || 'تحديث جديد.';
  return [first.replace(/\*\*/g, '').replace(/`/g, '')];
}

const repoCache = new Map();
async function releasesOf(repo) {
  if (!repoCache.has(repo)) {
    let list = [];
    try {
      list = await gh(`https://api.github.com/repos/${repo}/releases?per_page=40`);
    } catch (e) { console.error(`[skip] ${repo}: ${e.message}`); }
    repoCache.set(repo, Array.isArray(list) ? list : []);
  }
  return repoCache.get(repo);
}

const items = [];
for (const app of REG.apps) {
  if (app.kind !== 'app' || !app.repo) continue;
  const list = await releasesOf(app.release_repo || app.repo);
  const prefix = app.tag_prefix || '';
  const candidates = list
    .filter((r) => r && r.tag_name && !r.draft && !r.prerelease)
    .filter((r) => (prefix ? String(r.tag_name).startsWith(prefix) : true))
    .filter((r) => !prefix || String(r.tag_name) !== prefix);
  if (!candidates.length) continue;
  candidates.sort((a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0));
  const rel = candidates[0];
  const version = versionOf(app, rel.tag_name);
  if (!version) continue;
  if (published.has(`${app.id}@${version}`)) continue;
  const body = String(rel.body || '');
  if (INTERNAL.some((m) => body.includes(m))) { console.log(`[internal] ${app.id}@${version} — مستبعد`); continue; }
  items.push({ app, rel, version });
}

if (o.seed) {
  for (const it of items) {
    fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), app: it.app.id, name: it.app.name_ar, version: it.version, seeded: true }) + '\n');
    console.log(`[seed] ${it.app.id}@${it.version}`);
  }
  console.log(`اتسجل ${items.length} إصدار من غير نشر.`);
  process.exit(0);
}

if (!items.length) { console.log('مفيش إصدارات جديدة.'); process.exit(0); }

const todo = items.slice(0, Number(o.max) || 5);
for (const it of todo) {
  const notes = path.join('/tmp', `auto-${it.app.id}-${it.version}.txt`.replace(/[^\w.\-/]/g, '_'));
  fs.writeFileSync(notes, notesFrom(it.rel).join('\n'));
  const order = (n) => (/\.apk$/i.test(n) ? 0 : /\.exe$/i.test(n) ? 1 : /\.zip$/i.test(n) ? 2 : 3);
  const assets = (it.rel.assets || [])
    .filter((a) => !/source|sha256|checksum|\.(txt|json|md)$/i.test(a.name))
    .sort((a, b) => order(a.name) - order(b.name))
    .slice(0, 2);
  const links = assets.map((a) => {
    const label = /\.apk$/i.test(a.name) ? 'أندرويد' : /\.(exe|zip)$/i.test(a.name) ? 'ويندوز' : 'الملف';
    return `${label}=${a.browser_download_url}`;
  });
  links.push(`كل النسخ=${it.app.links?.releases || `https://github.com/${it.app.release_repo || it.app.repo}/releases`}`);
  const args = [path.join(HERE, 'publish.mjs'), '--app', it.app.id, '--version', it.version, '--notes', notes, '--date', String(it.rel.published_at || '').slice(0, 10)];
  for (const l of links) args.push('--link', l);
  if (o['token-file']) args.push('--token-file', o['token-file']);
  if (o['dry-run']) args.push('--dry-run');
  console.log(`\n=== ${it.app.id}@${it.version} (${it.rel.published_at})`);
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`فشل نشر ${it.app.id}@${it.version}`); process.exit(r.status || 1); }
}
