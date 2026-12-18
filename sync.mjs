#!/usr/bin/env node
/**
 * شبكة أمان: يقرأ إصدارات GitHub لكل البرامج وينشر أي إصدار جديد لسه ماتنشرش على تيليجرام.
 *
 *   node sync.mjs --dry-run              # يشوف إيه اللي هينزل بدون إرسال
 *   node sync.mjs --token-file /path     # ينشر الجديد فعلاً
 *   node sync.mjs --seed                 # يسجّل كل الإصدارات الحالية كمُنشَرة (بدون إرسال)
 *   node sync.mjs --since 2026-12-14     # يبص على إصدارات من التاريخ ده وبعده
 *   node sync.mjs --exclude-app <id>     # يستثني تطبيقًا من نشر الإصدار وتحديث الصفحة
 *
 * يسجّل اللي اتنشر في releases.jsonl، فمش هيكرر نفس الإصدار.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDaily } from './daily.mjs';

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
      try { const e = JSON.parse(l); return `${e.app}@${e.version}`; } catch { return null; }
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
  if (!o['dry-run'] && !o.seed && !o['seed-web']) {
    // البوست اليومي بيركب على نفس الدورة: لو المعاد جه والنهاردة لسه مفيش بوست، بينزل هنا.
    try {
      const daily = await runDaily({ tokenFile: o['token-file'], chat: o.chat });
      if (daily.status === 'posted') console.log(`[daily] ${daily.item.work.title} — ${daily.item.chapter} → ${daily.chat} (${daily.message_id})`);
      else console.log(`[daily] ${daily.status}`);
    } catch (e) {
      console.error(`[daily] فشل: ${e.message}`);
    }
  }
  if (o['gh-token-file']) GH_TOKEN = fs.readFileSync(o['gh-token-file'], 'utf8').trim();
  const done = postedKeys();
  const excludedApps = new Set(o['exclude-app']);
  if (o['dry-run'] && excludedApps.size) console.log(`[dry-run] app exclusions: ${[...excludedApps].join(', ')}`);
  const since = o.since ? new Date(o.since + 'T00:00:00Z') : new Date(Date.now() - 36 * 3600 * 1000);
  const trackedApps = reg.apps.filter((a) => a.kind === 'app' && a.repo && a.tag_prefix && !excludedApps.has(a.id));
  const androidApp = { id: 'sarab-android', name_ar: 'سَراب', kind: 'app', repo: 'seemoova-source/siraj-reading', tag_prefix: 'sarrab-android-v' };
  const scanApps = [...trackedApps, ...(excludedApps.has(androidApp.id) ? [] : [androidApp])];
  const repos = [...new Set(scanApps.map((a) => a.repo))];
  const found = [];

  for (const repo of repos) {
    const rels = await gh(`https://api.github.com/repos/${repo}/releases?per_page=30`);
    if (!Array.isArray(rels)) continue;
    for (const r of rels) {
      if (!r.published_at || new Date(r.published_at) < since || r.draft || r.prerelease || !Array.isArray(r.assets) || r.assets.length === 0) continue;
      const app = scanApps.find((a) => a.repo === repo && r.tag_name.startsWith(a.tag_prefix));
      if (!app) continue;
      const version = r.tag_name.slice(app.tag_prefix.length) || r.tag_name;
      if (r.draft || r.prerelease || !Array.isArray(r.assets) || r.assets.length === 0) continue;
      if (done.has(`${app.id}@${version}`)) continue;
      if (fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).some((line) => { try { const e = JSON.parse(line); return e.app === app.id && e.version === version; } catch { return false; } })) continue;
      found.push({ app, version, release: r });
    }
  }

  const githubErrorsAfterReleases = GH_ERRORS.length;
  if (githubErrorsAfterReleases) throw new Error(`فشل فحص GitHub في ${githubErrorsAfterReleases} مستودع؛ لم يُنشر شيء لتجنب اعتبار الفحص الجزئي سليمًا.`);

  const webApps = reg.apps.filter((a) => a.kind === 'web' && a.repo && a.links?.web && !excludedApps.has(a.id));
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
  if (githubErrorsAfterPages) console.error(`تعذر فحص ${githubErrorsAfterPages} مستودع صفحات بسبب معدل GitHub؛ ستظل فحوص الإصدارات المكتملة صالحة.`);

  if (o['seed-web']) {
    for (const w of webUpdates) {
      appendLog({ ts: new Date().toISOString(), app: w.app.id, name: w.app.name_ar, version: w.version, seeded: true, web: true });
      done.add(`${w.app.id}@${w.version}`);
    }
    console.log(`[seed-web] ${webUpdates.length} صفحة`);
    webUpdates.length = 0;
  }

  const all = [
    ...found.map((f) => ({ type: 'release', at: f.release.published_at, value: f })),
    ...webUpdates.map((w) => ({ type: 'web', at: w.commit.commit?.author?.date || w.commit.commit?.committer?.date || '', value: w })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  if (!all.length) { console.log(`مفيش جديد · تم فحص ${repos.length} مستودع إصدار و${webApps.length} صفحة · المكرر المتجاوز: ${done.size}`); return; }

  for (const item of all) {
    if (item.type === 'web') {
      const w = item.value;
      const text = [
        `🆕 ${w.app.name_ar}`,
        '━━━━━━━━━━━━━━',
        'اتحدّثت الصفحة؛ افتح الرابط عشان تشوف آخر التعديلات.',
        `تحميل: ${w.app.links.web}`,
        '━━━━━━━━━━━━━━',
        'من إنشاء حمدي خالد · تحديثات كل البرامج',
      ].map((l) => '\u200F' + l).join('\n');
      if (o['dry-run']) { console.log('-----'); console.log(text); console.log(`[زرار] 🌐 افتح الصفحة → ${w.app.links.web}`); continue; }
      if (o.seed) { appendLog({ ts: new Date().toISOString(), app: w.app.id, name: w.app.name_ar, version: w.version, seeded: true, web: true }); done.add(`${w.app.id}@${w.version}`); continue; }
      const token = fs.readFileSync(o['token-file'], 'utf8').trim();
      const chat = o.chat || reg.channel.chat_id || reg.channel.username;
      const sent = await send(token, chat, text, { text: '🌐 افتح الصفحة', url: w.app.links.web });
      appendLog({ ts: new Date().toISOString(), app: w.app.id, name: w.app.name_ar, version: w.version, chat: String(chat), message_id: sent.message_id, auto: true, web: true });
      done.add(`${w.app.id}@${w.version}`);
      console.log(`[sent] ${w.app.id} ${w.version} → ${chat} (${sent.message_id})`);
      continue;
    }
    const f = item.value;
    const body = bulletsFrom(f.release.body);
    const summary = body.slice(0, 4);
    const assetName = f.release.assets[0].name.toLowerCase();
    const platform = /\.apk$/i.test(assetName) ? 'أندرويد' : /\.(zip|exe|7z|msi)$/i.test(assetName) ? 'ويندوز' : 'الملف المرفق';
    const otherPlatform = platform === 'ويندوز' ? (f.app.id === 'sarab' ? 'النسخة متاحة لويندوز فقط هنا؛ أندرويد له إصدار منفصل.' : 'مفيش نسخة أندرويد في الإصدار ده حتى الآن.') : platform === 'أندرويد' ? (f.app.id === 'sarab-android' ? 'نسخة ويندوز منفصلة، وأحدثها موجودة كرابط مستقل.' : 'مفيش نسخة ويندوز في الإصدار ده حتى الآن.') : '';
    const lines = [
      `🆕 <b>${esc(f.app.name_ar)}</b>`,
      `🔖 نسخة ${platform} <b>${esc(f.version)}</b> · ${new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Cairo' }).format(new Date(f.release.published_at))}`,
      otherPlatform,
      '━━━━━━━━━━━━━━',
    ];
    if (summary.length) { lines.push('<b>الجديد في النسخة دي:</b>'); summary.forEach((b) => lines.push(`• ${esc(b)}`)); }
    lines.push('━━━━━━━━━━━━━━');
    lines.push(`<b>التحميل:</b> ${f.release.assets[0].browser_download_url}`);
    lines.push('من إنشاء حمدي خالد · تحديثات كل البرامج');
    const text = lines.map((l) => '\u200F' + l).join('\n');

    if (o.seed) {
      appendLog({ ts: new Date().toISOString(), app: f.app.id, name: f.app.name_ar, version: f.version, seeded: true });
      done.add(`${f.app.id}@${f.version}`);
      console.log(`[seed] ${f.app.id}@${f.version}`);
      continue;
    }
    if (o['dry-run']) { console.log('-----'); console.log(text); console.log(`[زرار] ⬇️ نزّل النسخة (${platform}) → ${f.release.assets[0].browser_download_url}`); continue; }
    const token = fs.readFileSync(o['token-file'], 'utf8').trim();
    const chat = o.chat || reg.channel.chat_id || reg.channel.username;
    const sent = await send(token, chat, text, { text: `⬇️ نزّل النسخة (${platform})`, url: f.release.assets[0].browser_download_url });
    appendLog({ ts: new Date().toISOString(), app: f.app.id, name: f.app.name_ar, version: f.version, chat: String(chat), message_id: sent.message_id, auto: true });
    done.add(`${f.app.id}@${f.version}`);
    console.log(`[sent] ${f.app.id}@${f.version} → ${chat} (${sent.message_id})`);
  }
}

main().catch((e) => { console.error('فشل: ' + e.message); process.exit(1); });
