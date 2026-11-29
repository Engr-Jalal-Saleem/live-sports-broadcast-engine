'use strict';

const fs = require('fs');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  startServer,
  api,
  probeMedia,
  resolveRepoPath,
  containsUrduScript
} = require('./helpers/harness');

describe('Tier 2 — Boundary, Validation & Corner-Case Contracts', () => {
  let server;

  before(async () => {
    server = await startServer();
  });

  after(async () => {
    if (server) await server.stop();
  });

  it('1. Blank API/RTMP keys stay in clean standby without crash-looping', async () => {
    const health = await api(server.baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json?.ok, true);

    const chat = await api(server.baseUrl, 'GET', '/api/chat/status');
    assert.equal(chat.status, 200);
    const chatState = chat.json?.status || chat.json?.chat?.status;
    assert.equal(chatState, 'standby');

    const rtmp = await api(server.baseUrl, 'GET', '/api/rtmp/status');
    assert.equal(rtmp.status, 200);
    const rtmpText = JSON.stringify(rtmp.json).toLowerCase();
    assert.ok(
      rtmpText.includes('standby') || rtmp.json?.active === false,
      `Expected RTMP standby with blank keys, got: ${rtmp.text}`
    );

    const feed = await api(server.baseUrl, 'GET', '/api/feed/status');
    assert.equal(feed.status, 200);
    assert.equal(server.proc.exitCode, null, 'Server process must remain running');
  });

  it('2. Chat poll deduplicates repeated voter IDs, supports vote-switching, and ignores non-1/2 spam', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const initialPoll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;
    const baseA = initialPoll.optionA.votes;
    const baseB = initialPoll.optionB.votes;

    const voterId = 'e2e-dedup-channel-001';
    for (let i = 0; i < 5; i += 1) {
      const r = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
        message: '1',
        channelId: voterId
      });
      assert.equal(r.status, 200);
    }

    let poll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;
    assert.equal(
      poll.optionA.votes,
      baseA + 1,
      `Expected repeated "1" from same channelId to count only once (got ${poll.optionA.votes - baseA})`
    );
    assert.equal(poll.optionB.votes, baseB);

    // Vote switching: same channelId switches from '1' to '2'
    const switchRes = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
      message: '2',
      channelId: voterId
    });
    assert.equal(switchRes.status, 200);

    poll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;
    assert.equal(poll.optionA.votes, baseA, 'Switching vote from 1 to 2 should decrement optionA');
    assert.equal(poll.optionB.votes, baseB + 1, 'Switching vote from 1 to 2 should increment optionB');

    // Non-vote spam messages must be ignored
    for (const spam of ['12', '100', 'hello', '', '   ', '1 2', '3']) {
      const r = await api(server.baseUrl, 'POST', '/api/chat/simulate-vote', {
        message: spam,
        channelId: `spam-user-${spam}`
      });
      assert.ok(r.status >= 200 && r.status < 500, `Spam message "${spam}" must not crash server`);
    }

    poll = (await api(server.baseUrl, 'GET', '/api/state')).json.match.poll;
    assert.equal(poll.optionA.votes, baseA, 'Spam messages must not alter optionA tally');
    assert.equal(poll.optionB.votes, baseB + 1, 'Spam messages must not alter optionB tally');
  });

  it('3. Undo on empty history returns { ok: false } gracefully without corrupting state', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const beforeState = (await api(server.baseUrl, 'GET', '/api/state')).json;

    const undoRes = await api(server.baseUrl, 'POST', '/api/undo');
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.json?.ok, false, 'Undo on fresh preset should return ok: false');

    const afterState = (await api(server.baseUrl, 'GET', '/api/state')).json;
    assert.equal(afterState.match.teams.batting.runs, beforeState.match.teams.batting.runs);
    assert.equal(afterState.match.derived.oversText, beforeState.match.derived.oversText);
  });

  it('4. Malformed and invalid API payloads never crash the server', async () => {
    // Raw invalid JSON
    const badJson = await api(server.baseUrl, 'POST', '/api/ball', '{bad json', {
      headers: { 'content-type': 'application/json' }
    });
    assert.ok(badJson.status >= 400 && badJson.status < 500, `Expected 4xx on malformed JSON, got ${badJson.status}`);

    // Invalid stage
    const badStage = await api(server.baseUrl, 'POST', '/api/stage', { stage: 'nonexistent_stage_xyz' });
    assert.ok(badStage.status >= 200 && badStage.status < 500);

    // Invalid poll vote option
    const badVote = await api(server.baseUrl, 'POST', '/api/poll/vote', { option: 'Z', count: -5 });
    assert.ok(badVote.status >= 200 && badVote.status < 500);

    // Empty ball body
    const emptyBall = await api(server.baseUrl, 'POST', '/api/ball', {});
    assert.ok(emptyBall.status >= 200 && emptyBall.status < 500);

    // Server must remain completely healthy after malformed inputs
    const stateCheck = await api(server.baseUrl, 'GET', '/api/state');
    assert.equal(stateCheck.status, 200);
    assert.ok(stateCheck.json?.match, 'Server state should remain intact after malformed inputs');
  });

  it('5. Over rollover (32.2 -> 33.2) and wicket depletion past nextBatters never crash', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const initialWormLen = (await api(server.baseUrl, 'GET', '/api/state')).json.match.wormData.length;

    // 6 consecutive legal balls from 32.2 -> 33.2
    for (let i = 0; i < 6; i += 1) {
      const r = await api(server.baseUrl, 'POST', '/api/ball', { runs: 1 });
      assert.equal(r.status, 200);
    }

    const afterOver = (await api(server.baseUrl, 'GET', '/api/state')).json.match;
    assert.equal(afterOver.derived.oversText, '33.2');
    assert.equal(afterOver.teams.batting.overs, 33);
    assert.equal(afterOver.teams.batting.ballsInOver, 2);
    assert.ok(afterOver.wormData.length > initialWormLen, 'Worm data should append on over completion');

    // Wicket depletion: record 8 consecutive wickets (starting from 3 -> caps at 10)
    for (let i = 0; i < 8; i += 1) {
      const r = await api(server.baseUrl, 'POST', '/api/ball', { runs: 0, isWicket: true });
      assert.equal(r.status, 200);
    }

    const afterWickets = (await api(server.baseUrl, 'GET', '/api/state')).json.match;
    assert.ok(afterWickets.teams.batting.wickets <= 10, 'Wickets must not exceed 10');
    assert.ok(Array.isArray(afterWickets.batters) && afterWickets.batters.length === 2);
  });

  it('6. TikTok SEO title strictly enforces <= 32 characters even with long team names', async () => {
    const genRes = await api(server.baseUrl, 'POST', '/api/seo/generate', {
      teamA: 'Pakistan Shaheens Emerging Xi',
      teamB: 'Sri Lanka Development Squad',
      tournament: 'ACC Mens Asia Cup Rising Stars Championship Final 2026'
    });
    assert.equal(genRes.status, 200, `Expected 200 from /api/seo/generate, got ${genRes.status}`);

    const seo = genRes.json?.seo || genRes.json;
    const tiktokTitle =
      seo.tiktok?.title || seo.tiktok?.en?.title || seo.platforms?.tiktok?.title || '';
    assert.ok(tiktokTitle.length > 0, 'TikTok title must be non-empty');
    assert.ok(
      tiktokTitle.length <= 32,
      `TikTok title exceeded 32-char boundary (${tiktokTitle.length} chars): "${tiktokTitle}"`
    );
  });

  it('7. Highlight clipper enforces <= 55s Instagram Reels duration cap even if 90s requested', async () => {
    const clipRes = await api(
      server.baseUrl,
      'POST',
      '/api/highlights/clip',
      { eventType: 'WICKET', durationSec: 90 },
      { timeoutMs: 30000 }
    );
    assert.equal(clipRes.status, 200, `Expected 200 from /api/highlights/clip, got ${clipRes.status}`);

    const clip = clipRes.json?.clip || clipRes.json;
    const videoPath = resolveRepoPath(clip.videoPath || clip.mp4Path || clip.filePath || clip.path);
    assert.ok(fs.existsSync(videoPath), `Highlight video not found at ${videoPath}`);

    const probe = await probeMedia(videoPath);
    assert.ok(
      probe.durationSec >= 1 && probe.durationSec <= 55,
      `Highlight clip duration must be clamped to [1, 55]s, got ${probe.durationSec}s`
    );
  });

  it('8. Urdu script purity and RTL/BDI isolation markers in broadcast views and commentary', async () => {
    await api(server.baseUrl, 'POST', '/api/preset/reset');
    const sixRes = await api(server.baseUrl, 'POST', '/api/ball', { runs: 6 });
    assert.equal(sixRes.status, 200);

    const commentaryUr =
      sixRes.json?.result?.commentary?.ur ||
      sixRes.json?.state?.lastBallEvent?.commentaryUr ||
      sixRes.json?.state?.commentary?.latest?.ur ||
      '';
    assert.ok(
      containsUrduScript(commentaryUr),
      `Expected pure Urdu Unicode script in SIX commentary, got: "${commentaryUr}"`
    );

    const html16x9 = (await api(server.baseUrl, 'GET', '/broadcast/16x9')).text;
    assert.match(html16x9, /dir\s*=\s*["']rtl["']|direction\s*:\s*rtl/i, '16:9 HTML must include RTL direction');
    assert.match(html16x9, /<bdi|dir\s*=\s*["']ltr["']/i, '16:9 HTML should isolate LTR numbers/tokens with <bdi> or dir="ltr"');
  });
});
