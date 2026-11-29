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
