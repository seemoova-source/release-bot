#!/usr/bin/env node
/**
 * شبكة أمان: يقرأ إصدارات GitHub لكل البرامج وينشر أي إصدار جديد لسه ماتنشرش على تيليجرام.
 *
 *   node sync.mjs --dry-run              # يشوف إيه اللي هينزل بدون إرسال
 *   node sync.mjs --token-file /path     # ينشر الجديد فعلاً
 *   node sync.mjs --seed                 # يسجّل كل الإصدارات الحالية كمُنشَرة (بدون إرسال)
 *   node sync.mjs --since 2026-12-14     # يبص على إصدارات من التاريخ ده وبعده
 *
 * يسجّل اللي اتنشر في releases.jsonl، فمش هيكرر نفس الإصدار.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, 'apps.json');
const LOG = path.join(HERE, 'releases.jsonl');

function parseArgs(argv) {
  const out = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (['dry-run', 'seed', 'json'].includes(k)) { out[k] = true; continue; }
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
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').replace(/\r/g, '').trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('|') && !/^https?:\/\//.test(l))
    .slice(0, 6);
}

let GH_TOKEN = '';
async function gh(url) {
  const headers = { 'User-Agent': 'release-bot', Accept: 'application/vnd.github+json' };
  if (GH_TOKEN) headers.Authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    console.error(`[تحذير] ${url} → ${res.status} ${res.statusText}`);
    return null;
  }
  return res.json();
}

async function send(token, chat, text) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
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
  const since = o.since ? new Date(o.since + 'T00:00:00Z') : new Date(Date.now() - 36 * 3600 * 1000);
  const repos = [...new Set(reg.apps.map((a) => a.repo).filter(Boolean))];
  const found = [];

  for (const repo of repos) {
    const rels = await gh(`https://api.github.com/repos/${repo}/releases?per_page=30`);
    if (!Array.isArray(rels)) continue;
    for (const r of rels) {
      if (!r.published_at || new Date(r.published_at) < since) continue;
      const app = reg.apps.find((a) => a.repo === repo && (a.tag_prefix ? r.tag_name.startsWith(a.tag_prefix) : true));
      if (!app) continue;
      const version = r.tag_name.slice(app.tag_prefix.length) || r.tag_name;
      if (done.has(`${app.id}@${version}`)) continue;
      found.push({ app, version, release: r });
    }
  }

  found.sort((a, b) => new Date(a.release.published_at) - new Date(b.release.published_at));
  if (!found.length) { console.log('مفيش جديد'); return; }

  for (const f of found) {
    const body = bulletsFrom(f.release.body);
    const lines = [
      `🆕 <b>${esc(f.release.name || f.app.name_ar)}</b>`,
      `🔖 الإصدار <b>${esc(f.version)}</b> · ${new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Cairo' }).format(new Date(f.release.published_at))}`,
      '━━━━━━━━━━━━━━',
    ];
    if (body.length) { lines.push('<b>الجديد في النسخة دي:</b>'); body.forEach((b) => lines.push(`• ${esc(b)}`)); }
    lines.push('━━━━━━━━━━━━━━');
    lines.push(`<b>التحميل:</b> ${f.release.html_url}`);
    lines.push('من إنشاء حمدي خالد · تحديثات كل البرامج');
    const text = lines.map((l) => '\u200F' + l).join('\n');

    if (o.seed) {
      fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), app: f.app.id, name: f.app.name_ar, version: f.version, seeded: true }) + '\n');
      console.log(`[seed] ${f.app.id}@${f.version}`);
      continue;
    }
    if (o['dry-run']) { console.log('-----'); console.log(text); continue; }
    const token = fs.readFileSync(o['token-file'], 'utf8').trim();
    const chat = o.chat || reg.channel.chat_id || reg.channel.username;
    const sent = await send(token, chat, text);
    fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), app: f.app.id, name: f.app.name_ar, version: f.version, chat: String(chat), message_id: sent.message_id, auto: true }) + '\n');
    console.log(`[sent] ${f.app.id}@${f.version} → ${chat} (${sent.message_id})`);
  }
}

main().catch((e) => { console.error('فشل: ' + e.message); process.exit(1); });
