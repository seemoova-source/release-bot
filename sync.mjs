#!/usr/bin/env node
/**
 * شبكة أمان: يفحص تحديثات البرامج والصفحات، ويجمع أحدث غير المنشور منها في ملخص أسبوعي.
 *
 *   node sync.mjs --dry-run              # يعاين الملخص بدون إرسال
 *   node sync.mjs --token-file /path     # ينشر الملخص يوم الجمعة بعد 20:00 بتوقيت القاهرة
 *   node sync.mjs --seed                 # يسجّل أحدث الإصدارات والصفحات كمُعلنة (بدون إرسال)
 *   node sync.mjs --since 2026-12-14     # يضيّق فحص الإصدارات من التاريخ ده
 *   node sync.mjs --exclude-app <id>     # يستثني من المزامنة الفردية، لا من الملخص الأسبوعي
 *
 * يسجّل المنشورات في releases.jsonl، عشان ما يكررش نفس الإصدار أو الملخص.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDaily } from './daily.mjs';
import { buildWeeklyDigest, latestPerProgram, releaseAppsForWeeklyDigest, weeklyState } from './weekly.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, 'apps.json');
const LOG = path.join(HERE, 'releases.jsonl');
let GH_ERRORS = [];
let GH_WARNINGS = [];

function appendLog(entry) {
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
}

function parseArgs(argv) {
  const out = { json: false, 'exclude-app': [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k === 'exclude-app') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--exclude-app needs an app id');
      out['exclude-app'].push(value);
      i++;
      continue;
    }
    if (['dry-run', 'seed', 'seed-web', 'json'].includes(k)) { out[k] = true; continue; }
    out[k] = argv[++i];
  }
  return out;
}

function postedKeys() {
  if (!fs.existsSync(LOG)) return new Set();
  return new Set(
    fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { const e = JSON.parse(l); return e.obsolete ? null : `${e.app}@${e.version}`; } catch { return null; }
    }).filter(Boolean)
  );
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function bulletsFrom(body) {
  if (!body) return [];
  return body.split('\n')
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').replace(/\*\*/g, '').replace(/\*/g, '').replace(/`/g, '').replace(/\r/g, '').trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('|') && !/^https?:\/\//.test(l) && !/^نسخة (ويندوز|أندرويد)/.test(l) && !/^جديد:?$/.test(l) && !/^من 1\./.test(l) && !/^من 1\.\d/.test(l))
    .slice(0, 6);
}

let GH_TOKEN = '';
async function gh(url) {
  const headers = { 'User-Agent': 'release-bot', Accept: 'application/vnd.github+json' };
  if (GH_TOKEN) headers.Authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const message = `[GitHub] ${res.status} ${res.statusText}: ${url}`;
    GH_ERRORS.push(message);
    GH_WARNINGS.push(message);
    console.error(message);
    return null;
  }
  return res.json();
}

async function send(token, chat, text, button) {
  const payload = { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (button) payload.reply_markup = { inline_keyboard: [[button]] };
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const d = await res.json();
  if (!d.ok) throw new Error(d.description || res.status);
  return d.result;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const reg = JSON.parse(fs.readFileSync(APPS, 'utf8'));
  if (o['gh-token-file']) GH_TOKEN = fs.readFileSync(o['gh-token-file'], 'utf8').trim();
  const done = postedKeys();
  const syncExcludedApps = new Set(o['exclude-app']);
  if (o['dry-run'] && syncExcludedApps.size) console.log(`[dry-run] weekly digest includes sync-excluded apps: ${[...syncExcludedApps].join(', ')}`);
  const since = o.since ? new Date(o.since + 'T00:00:00Z') : null;
  // SYNC_EXCLUDED_APPS applies to individual automatic sync posts, not this weekly digest.
  const trackedApps = releaseAppsForWeeklyDigest(reg.apps);
  const androidApp = { id: 'sarab-android', name_ar: 'سَراب', kind: 'app', repo: 'seemoova-source/siraj-reading', tag_prefix: 'sarrab-android-v' };
  const scanApps = [...trackedApps, ...(trackedApps.some((app) => app.id === androidApp.id) ? [] : [androidApp])];
  const repoOf = (a) => a.release_repo || a.repo;
  const repos = [...new Set(scanApps.map(repoOf))];
  const found = [];

  for (const repo of repos) {
    const rels = await gh(`https://api.github.com/repos/${repo}/releases?per_page=30`);
    if (!Array.isArray(rels)) continue;
    const latestByApp = new Map();
    for (const r of rels) {
      const INTERNAL_MARKERS = ['اختبار داخلي', 'اختبار داخلية', 'مش للعرض', 'مش منشورة على القناة', 'نسخة اختبار'];
      if (!r.published_at || (since && new Date(r.published_at) < since) || r.draft || r.prerelease || !Array.isArray(r.assets) || r.assets.length === 0) continue;
      if (INTERNAL_MARKERS.some((m) => String(r.body || '').includes(m))) continue;
      const app = scanApps.find((a) => repoOf(a) === repo && r.tag_name.startsWith(a.tag_prefix));
      if (!app) continue;
      const version = r.tag_name.slice(app.tag_prefix.length) || r.tag_name;
      const current = latestByApp.get(app.id);
      if (!current || new Date(r.published_at) > new Date(current.release.published_at)) latestByApp.set(app.id, { app, version, release: r });
    }
    for (const update of latestByApp.values()) {
      if (!done.has(`${update.app.id}@${update.version}`)) found.push(update);
    }
  }

  const githubErrorsAfterReleases = GH_ERRORS.length;
  if (githubErrorsAfterReleases) throw new Error(`فشل فحص GitHub في ${githubErrorsAfterReleases} مستودع؛ لم يُنشر شيء لتجنب اعتبار الفحص الجزئي سليمًا.`);

  const webApps = reg.apps.filter((a) => a.kind === 'web' && a.repo && a.links?.web);
  const pageSuccesses = new Set([
    'f02485b683f99f7d36196310a3db6efdeeda5f4c',
    '3b2c9addc21ecb49671e608b194d6222d61e7b66',
    '76ee839484d0547dad050f5e554d2e0aed18bcfd',
    '2fa132b6652948d491120b3d2e379ed4c121e41e',
    '02764f72c37ca9801eaad2995c3851453a14f1fa',
    '0ca0816850bff2a93b81b7722713358e87f4e354',
  ]);
  // Only files that actually serve the root homepage may trigger its update notice.
  // Paths are grounded in each repository's published root index and its loaded assets.
  const homepageFiles = {
    'rawi-studio': { exact: ['index.html'] },
    'seven-chapters': {
      exact: ['index.html', 'sw.js', 'manifest.webmanifest', 'assets/site.css', 'assets/site.js', 'assets/fonts.css', 'assets/icon-192.png', 'assets/icon-512.png', 'assets/icon-maskable-512.png'],
      prefixes: ['assets/fonts/', 'covers/'],
    },
    'prompt-library': {
      exact: ['index.html', 'novels7.js', 'covers.js', 'fonts.js', 'novels.json', '1-sw.js', '2-manifest.webmanifest', '3-icon-192-new.png', '3-icon-192.png', '4-icon-512.png', '4-icon-maskable-512.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'],
    },
    'siraj-web': { exact: ['index.html', 'sw.js', 'telegram-web-app.js', 'manifest.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'og-cover.jpg'] },
    'rawi-game-2d': { exact: ['index.html', 'sw.js', 'manifest.json', 'icon.png', 'icon-maskable.png'] },
  };
  function servesHomepage(appId, filename) {
    const file = String(filename || '').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!file || file.split('/').some((part) => part.toLowerCase().includes('preview'))) return false;
    const rules = homepageFiles[appId];
    return !!rules && (rules.exact.includes(file) || (rules.prefixes || []).some((prefix) => file.startsWith(prefix)));
  }

  const webUpdates = [];
  for (const app of webApps) {
    const commits = await gh(`https://api.github.com/repos/${app.repo}/commits?per_page=1`);
    if (!Array.isArray(commits)) continue;
    const c = commits[0];
    if (!c?.sha) continue;
    const version = `web:${c.sha}`;
    if (pageSuccesses.has(c.sha)) { done.add(`${app.id}@${version}`); continue; }
    if (done.has(`${app.id}@${version}`)) continue;
    const details = await gh(`https://api.github.com/repos/${app.repo}/commits/${c.sha}`);
    if (!details || !Array.isArray(details.files)) {
      console.error(`[skip] تعذر فحص الملفات المتغيرة في ${app.id}@${c.sha}؛ مش هنعلن عن تحديث الصفحة من غير تأكيد.`);
      continue;
    }
    const changed = details.files.map((f) => f.filename).filter((file) => servesHomepage(app.id, file));
    if (!changed.length) {
      console.log(`[skip-page] ${app.id}@${c.sha}: مفيش تغيير في ملفات الصفحة الرئيسية`);
      continue;
    }
    webUpdates.push({ app, version, commit: c, changedFiles: changed });
  }
  const githubErrorsAfterPages = GH_ERRORS.length - githubErrorsAfterReleases;
  if (githubErrorsAfterPages) {
    console.error(`تعذر فحص ${githubErrorsAfterPages} مستودع صفحات بسبب معدل GitHub؛ ستظل فحوص الإصدارات المكتملة صالحة.`);
    if (!o['dry-run'] && weeklyState(new Date(), reg.weekly || {}).due) {
      throw new Error('فشل فحص بعض الصفحات في موعد الملخص الأسبوعي؛ لن يُنشر ملخص ناقص.');
    }
  }

  if (o.seed || o['seed-web']) {
    const seeded = o.seed
      ? [...found.map((item) => ({ ...item, type: 'release' })), ...webUpdates.map((item) => ({ ...item, type: 'web' }))]
      : webUpdates.map((item) => ({ ...item, type: 'web' }));
    for (const item of seeded) {
      appendLog({ ts: new Date().toISOString(), app: item.app.id, name: item.app.name_ar, version: item.version, seeded: true, web: item.type === 'web' });
      done.add(`${item.app.id}@${item.version}`);
    }
    console.log(`[seed${o['seed-web'] && !o.seed ? '-web' : ''}] ${seeded.length} تحديث`);
    if (o.seed || o['seed-web']) {
      if (o.seed) return;
      webUpdates.length = 0;
    }
  }

  const items = latestPerProgram([
    ...found.map((f) => ({
      type: 'release', app: f.app, version: f.version, release: f.release,
      at: f.release.published_at, note: bulletsFrom(f.release.body)[0] || 'إصدار جديد.',
    })),
    ...webUpdates.map((w) => ({
      type: 'web', app: w.app, version: w.version, commit: w.commit,
      at: w.commit.commit?.author?.date || w.commit.commit?.committer?.date || '',
      note: w.commit.commit?.message?.split('\n')[0] || 'تحديث للصفحة.',
    })),
  ]);
  const now = new Date();
  const weekly = weeklyState(now, reg.weekly || {});
  const ledger = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean) : [];
  const weeklyRunExists = ledger.some((entry) => ['weekly-check', 'weekly-digest'].includes(entry.type) && entry.date === weekly.date);
  const chat = o.chat || reg.weekly?.chat_id || reg.channel.chat_id || reg.channel.username;

  if (o['dry-run']) {
    console.log(`[weekly] ${weekly.due ? 'موعد الملخص' : 'لسه مش موعد الملخص'} · ${weekly.date} · ${items.length} تحديث غير منشور`);
    if (items.length) { console.log('-----'); console.log(buildWeeklyDigest(items, now, reg.weekly || {})); }
    else console.log('[weekly] لا توجد تحديثات غير منشورة');
    return;
  }

  if (weekly.due && !weeklyRunExists) {
    if (items.length) {
      if (!o['token-file']) throw new Error('مفيش توكن: --token-file');
      const token = fs.readFileSync(o['token-file'], 'utf8').trim();
      if (!token) throw new Error('ملف التوكن فاضي');
      const text = buildWeeklyDigest(items, now, reg.weekly || {});
      const sent = await send(token, chat, text);
      const rows = [
        { ts: new Date().toISOString(), type: 'weekly-digest', date: weekly.date, chat: String(chat), message_id: sent.message_id, programs: items.map((item) => `${item.app.id}@${item.version}`) },
        ...items.map((item) => ({ ts: new Date().toISOString(), app: item.app.id, name: item.app.name_ar, version: item.version, chat: String(chat), message_id: sent.message_id, weekly: true, web: item.type === 'web' })),
      ];
      fs.appendFileSync(LOG, rows.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      console.log(`[weekly] اتنشر ملخص ${weekly.date} · ${items.length} برنامج · ${chat} (${sent.message_id})`);
    } else {
      appendLog({ ts: new Date().toISOString(), type: 'weekly-check', date: weekly.date, empty: true });
      console.log(`[weekly] مفيش تحديثات جديدة يوم ${weekly.date}`);
    }
  } else if (weekly.due && weeklyRunExists) {
    console.log(`[weekly] اتراجع ملخص ${weekly.date} بالفعل`);
  } else {
    console.log(`[weekly] ${items.length} تحديث محفوظ للملخص الأسبوعي القادم`);
  }

  try {
    const daily = await runDaily({ tokenFile: o['token-file'] });
    if (daily.status === 'posted') console.log(`[daily] ${daily.item.work.title} — ${daily.item.chapter} → ${daily.chat} (${daily.message_id})`);
    else console.log(`[daily] ${daily.status}`);
  } catch (e) {
    console.error(`[daily] فشل: ${e.message}`);
  }
}

main().catch((e) => { console.error('فشل: ' + e.message); process.exit(1); });
