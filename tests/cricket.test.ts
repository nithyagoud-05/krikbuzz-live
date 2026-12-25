import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildScorecard,
  findTurningPoints,
  formatOvers,
  getDeliveryPosition,
  getOverBucket,
  shouldRotateForRuns,
} from '../shared/cricket.ts';
import type { BallDoc } from '../shared/cricket.ts';

function makeBall(overrides: Partial<BallDoc> & { seq: number }): BallDoc {
  const batRuns = overrides.batRuns ?? 0;
  const extraType = overrides.extraType ?? 'none';
  const extraRuns = overrides.extraRuns ?? 0;
  const legal = overrides.legal ?? (extraType !== 'wide' && extraType !== 'noball');
  return {
    matchId: 'demo',
    runId: 'run-test',
    innings: 1,
    over: 1,
    ball: 1,
    legal,
    striker: 'A. Sharma',
    nonStriker: 'R. Kulkarni',
    bowler: 'M. Siraj',
    batRuns,
    extraType,
    extraRuns,
    totalRuns: batRuns + extraRuns,
    wicket: null,
    createdAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

test('wides are not legal balls, not balls faced, and are charged to bowler', () => {
  const balls: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, extraType: 'wide', extraRuns: 1 }),
    makeBall({ seq: 2, over: 1, ball: 1, batRuns: 4 }),
  ];

  const sc = buildScorecard(balls, ['Team A', 'Team B'], 5);
  const inn = sc.innings[0];

  assert.equal(inn.runs, 5);
  assert.equal(inn.legalBalls, 1);
  assert.equal(inn.overs, '0.1');
  assert.equal(inn.extras.wides, 1);
  assert.equal(inn.batters[0].runs, 4);
  assert.equal(inn.batters[0].balls, 1); // wide did not count as ball faced
  assert.equal(inn.bowlers[0].legalBalls, 1);
  assert.equal(inn.bowlers[0].runsConceded, 5);
  assert.equal(inn.bowlers[0].wides, 1);
});

test('no-balls are not legal balls, count as balls faced, and charge bowler bat+penalty', () => {
  const balls: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, extraType: 'noball', extraRuns: 1, batRuns: 6 }),
  ];

  const sc = buildScorecard(balls, ['Team A', 'Team B'], 5);
  const inn = sc.innings[0];

  assert.equal(inn.runs, 7);
  assert.equal(inn.legalBalls, 0);
  assert.equal(inn.overs, '0.0');
  assert.equal(inn.extras.noballs, 1);
  assert.equal(inn.batters[0].runs, 6);
  assert.equal(inn.batters[0].balls, 1); // no-ball IS a ball faced
  assert.equal(inn.batters[0].sixes, 1);
  assert.equal(inn.bowlers[0].legalBalls, 0);
  assert.equal(inn.bowlers[0].runsConceded, 7);
  assert.equal(inn.bowlers[0].noBalls, 1);
});

test('byes and leg-byes are legal balls NOT credited to batter or charged to bowler', () => {
  const balls: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, extraType: 'bye', extraRuns: 2 }),
    makeBall({ seq: 2, over: 1, ball: 2, extraType: 'legbye', extraRuns: 1 }),
  ];

  const sc = buildScorecard(balls, ['Team A', 'Team B'], 5);
  const inn = sc.innings[0];

  assert.equal(inn.runs, 3);
  assert.equal(inn.legalBalls, 2);
  assert.equal(inn.overs, '0.2');
  assert.equal(inn.extras.byes, 2);
  assert.equal(inn.extras.legbyes, 1);
  assert.equal(inn.batters[0].runs, 0);
  assert.equal(inn.batters[0].balls, 2);
  assert.equal(inn.bowlers[0].legalBalls, 2);
  assert.equal(inn.bowlers[0].runsConceded, 0);
});

test('bowler credited wickets exclude run_out, obstructing_field, and retired_out', () => {
  const balls: BallDoc[] = [
    makeBall({
      seq: 1,
      over: 1,
      ball: 1,
      wicket: { kind: 'bowled', outBatter: 'A. Sharma' },
    }),
    makeBall({
      seq: 2,
      over: 1,
      ball: 2,
      striker: 'V. Nair',
      wicket: { kind: 'run_out', outBatter: 'V. Nair', fielder: 'S. Gill' },
    }),
    makeBall({
      seq: 3,
      over: 1,
      ball: 3,
      striker: 'S. Iyer',
      wicket: { kind: 'caught', outBatter: 'S. Iyer', fielder: 'P. Patel' },
    }),
    makeBall({
      seq: 4,
      over: 1,
      ball: 4,
      striker: 'K. Verma',
      wicket: { kind: 'retired_out', outBatter: 'K. Verma' },
    }),
  ];

  const sc = buildScorecard(balls, ['Team A', 'Team B'], 5);
  const inn = sc.innings[0];

  assert.equal(inn.wickets, 4);
  assert.equal(inn.bowlers[0].wickets, 2); // bowled + caught only
});

test('strike rotation helper obeys wide, noball, bye, and bat-run parity', () => {
  assert.equal(shouldRotateForRuns(1, 'none', 0), true);
  assert.equal(shouldRotateForRuns(2, 'none', 0), false);
  assert.equal(shouldRotateForRuns(0, 'bye', 1), true);
  assert.equal(shouldRotateForRuns(0, 'legbye', 2), false);
  assert.equal(shouldRotateForRuns(0, 'wide', 1), false); // single wide stays on strike
  assert.equal(shouldRotateForRuns(0, 'wide', 2), true); // wide + 1 run rotates
  assert.equal(shouldRotateForRuns(0, 'noball', 1), false); // no-ball penalty does not rotate
  assert.equal(shouldRotateForRuns(1, 'noball', 1), true); // bat 1 off no-ball rotates
});

test('over positions and formatting are 1-indexed for overs/balls', () => {
  assert.deepEqual(getDeliveryPosition(0), { over: 1, ball: 1 });
  assert.deepEqual(getDeliveryPosition(5), { over: 1, ball: 6 });
  assert.deepEqual(getDeliveryPosition(6), { over: 2, ball: 1 });
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(11), '1.5');
  assert.equal(getOverBucket(5), '0-5');
  assert.equal(getOverBucket(6), '6-10');
  assert.equal(getOverBucket(10), '6-10');
  assert.equal(getOverBucket(11), '11+');
});

test('scorecard handles innings break, target chase victory, and replay determinism', () => {
  const ordered: BallDoc[] = [
    makeBall({ seq: 1, innings: 1, over: 1, ball: 1, batRuns: 4 }),
    makeBall({ seq: 2, innings: 1, over: 1, ball: 2, batRuns: 6 }),
    makeBall({ seq: 3, innings: 1, over: 1, ball: 3, batRuns: 0 }),
    makeBall({ seq: 4, innings: 1, over: 1, ball: 4, batRuns: 1 }),
    makeBall({ seq: 5, innings: 1, over: 1, ball: 5, batRuns: 0 }),
    makeBall({ seq: 6, innings: 1, over: 1, ball: 6, batRuns: 1 }),
    // Innings 2 chase in 1-over match (target = 13)
    makeBall({ seq: 7, innings: 2, over: 1, ball: 1, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 6 }),
    makeBall({ seq: 8, innings: 2, over: 1, ball: 2, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 6 }),
    makeBall({ seq: 9, innings: 2, over: 1, ball: 3, striker: 'D. Padikkal', nonStriker: 'S. Gill', bowler: 'B. Kumar', batRuns: 1 }),
  ];

  const scOrdered = buildScorecard(ordered, ['Team A', 'Team B'], 1);
  const shuffled = [ordered[6], ordered[2], ordered[8], ordered[0], ordered[4], ordered[1], ordered[7], ordered[3], ordered[5]];
  const scShuffled = buildScorecard(shuffled, ['Team A', 'Team B'], 1);

  assert.deepEqual(scShuffled, scOrdered);
  assert.equal(scOrdered.target, 13);
  assert.equal(scOrdered.status, 'completed');
  assert.equal(scOrdered.result, 'Team B won by 10 wickets');
});

test('findTurningPoints flags wickets, sixes, and 15+ run overs', () => {
  const balls: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, batRuns: 6 }),
    makeBall({ seq: 2, over: 1, ball: 2, batRuns: 4 }),
    makeBall({ seq: 3, over: 1, ball: 3, batRuns: 4 }),
    makeBall({ seq: 4, over: 1, ball: 4, batRuns: 2 }),
    makeBall({ seq: 5, over: 1, ball: 5, wicket: { kind: 'lbw', outBatter: 'A. Sharma' } }),
    makeBall({ seq: 6, over: 1, ball: 6, batRuns: 0 }),
  ];

  const tps = findTurningPoints(balls);
  assert.equal(tps.filter((t) => t.kind === 'six').length, 1);
  assert.equal(tps.filter((t) => t.kind === 'wicket').length, 1);
  assert.equal(tps.filter((t) => t.kind === 'big_over').length, 1);
});
