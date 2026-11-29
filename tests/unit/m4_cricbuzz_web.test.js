const test = require('node:test');
const assert = require('node:assert');
const { CricbuzzWebProvider, extractObject, parseRecentOvers, unescapeFlight, mapState } = require('../../server/feeds/providers/cricbuzzWeb');

test('parseRecentOvers maps Cricbuzz tokens', () => {
  const o = parseRecentOvers('...  | 1 0 W 0 0 0  | 1 0 0 1 0 L1');
  assert.deepStrictEqual(o, [['1', '0', 'W', '0', '0', '0'], ['1', '0', '0', '1', '0', '1lb']]);
});

test('extractObject brace-matches escaped flight JSON', () => {
  const html = String.raw`self.push("{\"miniscore\":{\"a\":{\"b\":\"x}y\"},\"n\":1},\"other\":2}")`;
  const r = extractObject(unescapeFlight(html), 'miniscore');
  assert.strictEqual(r.value.n, 1);
});

test('mapState', () => {
  assert.strictEqual(mapState('Complete', 'X won by 7 runs'), 'completed');
  assert.strictEqual(mapState('In Progress', ''), 'live');
  assert.strictEqual(mapState('Innings Break', 'Innings Break'), 'live');
  assert.strictEqual(mapState('Preview', 'Starts at 3pm'), 'upcoming');
});

test('fetchMatchState parses a minimal embedded page', async () => {
  const mini = { inningsId: 1, batTeam: { teamId: 1, teamScore: 100, teamWkts: 2 }, overs: 12.3,
    batsmanStriker: { id: 5, name: 'A Bat', runs: 40, balls: 30, fours: 3, sixes: 1 },
    batsmanNonStriker: { id: 6, name: 'B Bat', runs: 10, balls: 12, fours: 1, sixes: 0 },
    bowlerStriker: { id: 9, name: 'C Bowl', overs: 3.1, maidens: 0, runs: 20, wickets: 1 },
    partnerShip: { runs: 33, balls: 20 }, recentOvsStats: '1 0 4 | 1 W',
    matchScoreDetails: { inningsScoreList: [{ inningsId: 1, batTeamId: 1, score: 100, wickets: 2, overs: 12.3, ballNbr: 75 }] } };
  const header = { matchFormat: 'T20', seriesName: 'Test Cup', matchDescription: 'Final', status: 'Live', team1: { id: 1, name: 'Pakistan', shortName: 'PAK' }, team2: { id: 2, name: 'India', shortName: 'IND' }, venue: { name: 'Gaddafi', city: 'Lahore' } };
  const body = `{"miniscore":${JSON.stringify(mini)},"matchHeader":${JSON.stringify(header)}}`.replace(/"/g, '\\"');
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => body });
  const p = new CricbuzzWebProvider({ fetchImpl });
  p.slugs.set('1', 'x');
  const s = await p.fetchMatchState('1');
  assert.strictEqual(s.teams.batting.name, 'Pakistan');
  assert.strictEqual(s.teams.bowling.name, 'India');
  assert.strictEqual(s.runs, 100);
  assert.strictEqual(s.overs, 12);
  assert.strictEqual(s.ballsInOver, 3);
  assert.strictEqual(s.batters[0].onStrike, true);
  assert.strictEqual(s.currentOver.balls.length, 2);
});

test('state swaps sides on innings change and resets on a new match (no accumulated garbage)', () => {
  const { MatchStateManager } = require('../../server/state');
  const { AICommentaryEngine } = require('../../server/commentary/aiCommentary');
  const sm = new MatchStateManager(new AICommentaryEngine());
  const base = { format: 'ODI', maxOvers: 50, force: true };
  sm.applyExternalScoreSync({ ...base, teams: { batting: { name: 'Pakistan A', code: 'PAKA', runs: 216, wickets: 9, overs: 50, ballsInOver: 0 }, bowling: { name: 'Sri Lanka A', code: 'SLA' } }, runs: 216, wickets: 9, overs: 50, ballsInOver: 0 });
  sm.applyExternalScoreSync({ ...base, teams: { batting: { name: 'Sri Lanka A', code: 'SLA', runs: 18, wickets: 0, overs: 2, ballsInOver: 2 }, bowling: { name: 'Pakistan A', code: 'PAKA', runs: 216, wickets: 9, overs: 50, ballsInOver: 0 } }, runs: 18, wickets: 0, overs: 2, ballsInOver: 2, innings: 2 });
  const t = sm.getSnapshot().match.teams;
  assert.strictEqual(t.batting.name, 'Sri Lanka A');
  assert.strictEqual(t.batting.runs, 18);
  assert.strictEqual(t.bowling.runs, 216);
  sm.applyExternalScoreSync({ ...base, teams: { batting: { name: 'India', code: 'IND', runs: 5, wickets: 0, overs: 1, ballsInOver: 0 }, bowling: { name: 'New Zealand', code: 'NZ' } }, runs: 5, wickets: 0, overs: 1, ballsInOver: 0 });
  const t2 = sm.getSnapshot().match.teams;
  assert.strictEqual(t2.batting.name, 'India');
  assert.strictEqual(t2.batting.runs, 5);
  assert.strictEqual(t2.bowling.runs, 0);
});
