const MAX_MESSAGE_LENGTH = 3800;

function localParts(value, timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(value).reduce((out, part) => {
    out[part.type] = part.value;
    return out;
  }, {});
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function slotMinutes(slot = '20:00') {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(slot));
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    throw new Error(`معاد الملخص الأسبوعي غير مفهوم: ${slot}`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function weeklyState(now = new Date(), config = {}) {
  const timezone = config.timezone || 'Africa/Cairo';
  const parts = localParts(now, timezone);
  const firstDate = config.first_date || '2026-12-25';
  const targetDay = config.day || 'Friday';
  return {
    ...parts,
    timezone,
    due: parts.date >= firstDate && parts.weekday === targetDay && parts.minutes >= slotMinutes(config.slot || '20:00'),
  };
}

export function releaseAppsForWeeklyDigest(apps) {
  // Weekly release targets come from the registry, never the automatic-sync exclusion list.
  return apps.filter((app) => app.kind === 'app' && app.repo && app.tag_prefix != null);
}

export function hasWeeklyDigestForDate(entries, date) {
  return entries.some((entry) => entry?.type === 'weekly-digest' && entry.date === date);
}

export function latestPerProgram(items) {
  const byProgram = new Map();
  for (const item of items) {
    const current = byProgram.get(item.app.id);
    const timestamp = new Date(item.at || item.release?.published_at || item.commit?.commit?.author?.date || 0).getTime();
    const currentTimestamp = current
      ? new Date(current.at || current.release?.published_at || current.commit?.commit?.author?.date || 0).getTime()
      : -Infinity;
    if (!current || timestamp >= currentTimestamp) byProgram.set(item.app.id, item);
  }
  return [...byProgram.values()].sort((a, b) => a.app.name_ar.localeCompare(b.app.name_ar, 'ar'));
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeHref(value) {
  const url = String(value || '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(url) ? escapeHtml(url) : '';
}

function linkLabel(asset) {
  const name = String(asset?.name || '').toLowerCase();
  if (/\.apk$/.test(name)) return 'أندرويد';
  if (/\.(zip|exe|7z|msi)$/.test(name)) return 'ويندوز';
  return 'تحميل';
}

function itemLinks(item) {
  const links = [];
  if (item.type === 'release') {
    const downloadPrefix = item.app.repo ? `https://github.com/${item.app.repo}/releases/download/`.toLowerCase() : '';
    const seenPlatforms = new Set();
    for (const asset of item.release?.assets || []) {
      const label = linkLabel(asset);
      const rawUrl = String(asset.browser_download_url || '').trim();
      const href = rawUrl.toLowerCase().startsWith(downloadPrefix) ? safeHref(rawUrl) : '';
      if (!href || seenPlatforms.has(label)) continue;
      seenPlatforms.add(label);
      links.push(`<a href="${href}">${label}</a>`);
    }
    const web = safeHref(item.app.links?.web);
    if (web) links.push(`<a href="${web}">ويب</a>`);
    if (!links.length && item.app.links?.releases) {
      const releases = safeHref(item.app.links.releases);
      if (releases) links.push(`<a href="${releases}">الإصدارات</a>`);
    }
  } else {
    const web = safeHref(item.app.links?.web);
    if (web) links.push(`<a href="${web}">الويب</a>`);
  }
  return links;
}

function shortNote(item, max = 110) {
  const raw = String(item.note || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return item.type === 'release' ? 'إصدار جديد.' : 'تحديث للصفحة.';
  if (raw.length <= max) return raw;
  return `${raw.slice(0, max - 1).trimEnd()}…`;
}

export function buildWeeklyDigest(items, now = new Date(), config = {}) {
  const state = weeklyState(now, config);
  const dateLabel = new Intl.DateTimeFormat('ar-EG', {
    timeZone: state.timezone, day: 'numeric', month: 'long', year: 'numeric',
  }).format(now);
  const lines = [`📦 <b>ملخص تحديثات الأسبوع</b> · ${escapeHtml(dateLabel)}`];
  for (const item of latestPerProgram(items)) {
    const version = item.version ? ` <code>${escapeHtml(item.version)}</code>` : '';
    lines.push(`• <b>${escapeHtml(item.app.name_ar)}</b>${version}`);
    lines.push(`  ${escapeHtml(shortNote(item))}`);
    const links = itemLinks(item);
    if (links.length) lines.push(`  ${links.join(' · ')}`);
  }
  const text = lines.join('\n');
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`ملخص الأسبوع طويل (${text.length} حرفًا)، الحد الآمن ${MAX_MESSAGE_LENGTH}.`);
  }
  return text;
}

export { MAX_MESSAGE_LENGTH };
