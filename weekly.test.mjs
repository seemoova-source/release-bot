import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWeeklyDigest, hasWeeklyDigestForDate, latestPerProgram, releaseAppsForWeeklyDigest, weeklyState,
} from './weekly.mjs';

const config = { day: 'Friday', slot: '20:00', timezone: 'Africa/Cairo', first_date: '2026-12-25' };

test('weekly schedule waits until the configured first Friday and slot in Cairo', () => {
  assert.equal(weeklyState(new Date('2026-12-18T18:30:00Z'), config).due, false);
  assert.equal(weeklyState(new Date('2026-12-25T17:59:00Z'), config).due, false);
  assert.equal(weeklyState(new Date('2026-12-25T18:00:00Z'), config).due, true);
  assert.equal(weeklyState(new Date('2026-12-26T18:30:00Z'), config).due, false);
});

test('weekly release scan includes apps excluded from automatic sync', () => {
  const maqam = { id: 'maqam-al-harf', kind: 'app', repo: 'seemoova-source/maqam-al-harf', tag_prefix: 'v' };
  const sarabVoice = { id: 'sarab-voice', kind: 'app', repo: 'seemoova-source/sarab-voice', tag_prefix: '' };
  const unrelated = { id: 'page', kind: 'web', repo: 'seemoova-source/page', tag_prefix: '' };
  const syncExcludedApps = new Set(['maqam-al-harf']);
  assert(syncExcludedApps.has(maqam.id));
  assert.deepEqual(releaseAppsForWeeklyDigest([maqam, sarabVoice, unrelated]), [maqam, sarabVoice]);
});

test('digest ledger marker is specific to the date and digest type', () => {
  assert.equal(hasWeeklyDigestForDate([{ type: 'weekly-check', date: '2026-12-25' }], '2026-12-25'), false);
  assert.equal(hasWeeklyDigestForDate([{ type: 'weekly-digest', date: '2026-12-25' }], '2026-12-25'), true);
  assert.equal(hasWeeklyDigestForDate([{ type: 'weekly-digest', date: '2026-12-25' }], '2027-01-01'), false);
});

test('latestPerProgram keeps Maqam 1.0.13 instead of an older release', () => {
  const app = { id: 'maqam-al-harf', name_ar: 'مقام الحرف' };
  const older = { app, version: '1.0.12', at: '2026-12-18T13:12:00Z' };
  const newer = { app, version: '1.0.13', at: '2026-12-18T13:36:00Z' };
  assert.deepEqual(latestPerProgram([older, newer]), [newer]);
});

test('digest escapes external text and links only safe HTTPS assets', () => {
  const item = {
    type: 'release',
    app: { id: 'x', name_ar: '<script>اسم</script>', repo: 'owner/repo', links: { web: 'javascript:alert(1)' } },
    version: '1.2',
    at: '2026-12-25T17:00:00Z',
    note: '<b>تغيير</b>',
    release: { assets: [
      { name: 'Fake.apk', browser_download_url: 'https://evil.example/Fake.apk' },
      { name: 'App.apk', browser_download_url: 'https://github.com/owner/repo/releases/download/v1.2/App.apk' },
    ] },
  };
  const text = buildWeeklyDigest([item], new Date('2026-12-25T18:00:00Z'), config);
  assert.match(text, /&lt;script&gt;/);
  assert.match(text, /&lt;b&gt;تغيير&lt;\/b&gt;/);
  assert.match(text, /href="https:\/\/github\.com\/owner\/repo\/releases\/download\/v1\.2\/App\.apk"/);
  assert.doesNotMatch(text, /evil\.example/);
  assert.doesNotMatch(text, /javascript:/);
});

test('digest rejects a post that exceeds the safe Telegram message size', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({
    type: 'web',
    app: { id: `a${i}`, name_ar: `برنامج ${i}`, links: { web: `https://example.test/${i}` } },
    version: `web:${i}`,
    at: '2026-12-25T17:00:00Z',
    note: 'تحديث جديد '.repeat(20),
  }));
  assert.throws(() => buildWeeklyDigest(items, new Date('2026-12-25T18:00:00Z'), config), /طويل/);
});
