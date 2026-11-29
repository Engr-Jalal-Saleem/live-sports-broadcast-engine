const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { generateSeoMetadata } = require('../../server/publishing/thumbnailAndSeo');
const { shouldClipBall, buildSrtContent, formatSrtTime } = require('../../server/highlights/highlightClipper');
const { SheetsTracker, sanitizeCsvCell } = require('../../server/integrations/sheetsTracker');

test('generateSeoMetadata builds bilingual EN + Pakistani Urdu metadata for YT/FB/TikTok', () => {
  const seo = generateSeoMetadata({
    id: '161296',
    tournament: 'INDIA TOUR OF NEW ZEALAND 2026 • 2ND TEST',
    venue: 'Basin Reserve, Wellington',
    format: 'TEST',
    teams: {
      batting: { name: 'New Zealand', code: 'NZ', runs: 133, wickets: 3 },
      bowling: { name: 'India', code: 'IND', runs: 246, wickets: 10 }
    }
  });
  assert.ok(seo.youtube.titleEn.includes('New Zealand vs India'));
  assert.ok(/[\u0600-\u06FF]/.test(seo.youtube.titleUr), 'Urdu title must contain Urdu script');
  assert.ok(seo.youtube.tags.length >= 6);
  assert.ok(seo.facebook.description.includes('LIVE NOW'));
  assert.ok(seo.tiktok.title.includes('#LiveCricket'));
});

test('shouldClipBall triggers on sixes, wickets, and final-over fours only', () => {
  assert.strictEqual(shouldClipBall({ isSix: true }), true);
  assert.strictEqual(shouldClipBall({ isWicket: true }), true);
  assert.strictEqual(shouldClipBall({ isFour: true, isFinalOver: true }), true);
  assert.strictEqual(shouldClipBall({ isFour: true, isFinalOver: false }), false);
  assert.strictEqual(shouldClipBall({ runs: 1 }), false);
});

test('buildSrtContent produces valid SRT blocks with EN and Urdu', () => {
  assert.strictEqual(formatSrtTime(1.5), '00:00:01,500');
  const srt = buildSrtContent('HUGE SIX!', 'زبردست چھکا!', 6);
  assert.ok(srt.includes('00:00:00,200 -->'));
  assert.ok(srt.includes('HUGE SIX!'));
  assert.ok(srt.includes('زبردست چھکا!'));
});

test('SheetsTracker logs to local JSONL and invokes gsheets mutate append when configured', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-test-'));
  const calls = [];
  const tracker = new SheetsTracker({
    sheetId: 'SHEET_123',
    rootDir: tmpDir,
    execImpl: async (args) => {
      calls.push(args);
      return { stdout: 'Appended 1 row', stderr: '' };
    }
  });
  assert.strictEqual(sanitizeCsvCell('a,b\nc'), 'a;b c');
  const res = await tracker.logSchedule({
    matchId: '177218',
    title: 'Pakistan A vs Sri Lanka A',
    tournament: 'Asia Cup Rising Stars',
    format: 'ODI',
    status: 'live',
    priority: 140,
    provider: 'cricbuzz-web',
    autoSelected: true
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.remote, true);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0].slice(0, 4), ['mutate', 'append', 'SHEET_123', 'Match_Schedule']);
  assert.ok(fs.existsSync(path.join(tmpDir, 'data', 'kpi_log.jsonl')));
});
