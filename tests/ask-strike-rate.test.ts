import test from 'node:test';
import assert from 'node:assert/strict';
import type { BallDoc } from '../shared/cricket.ts';
import { computeGroundedAnswer, routeAskQuestion } from '../server/ask.ts';

function makeBall(overrides: Partial<BallDoc> & { seq: number; striker: string; bowler: string }): BallDoc {
  return {
    matchId: 'demo',
    runId: 'run-sr-1',
    innings: 1,
    over: 1,
    ball: 1,
    legal: true,
    nonStriker: 'R. Kulkarni',
    batRuns: 0,
    extraType: 'none',
    extraRuns: 0,
    totalRuns: overrides.batRuns ?? 0,
    wicket: null,
    createdAt: new Date(1_700_000_000_000 + overrides.seq * 1000).toISOString(),
    ...overrides,
  };
}

const TEAMS: [string, string] = ['Mumbai Mavericks', 'Delhi Daredevils'];

// Fixture balls:
// A. Sharma:
//   seq 1: 4 runs (legal)
//   seq 2: wide (1 extra, 0 bat, NOT legal, excluded from balls faced!)
//   seq 3: 2 runs + noball (1 extra, counts as ball faced!)
//   seq 4: 0 runs (legal)
//   => 6 runs off 3 balls faced => SR 200.0 (evidenceSeqs: [1, 3, 4])
// R. Kulkarni:
//   seq 5: 6 runs (legal)
//   seq 6: 0 runs (legal)
//   seq 7: bye 1 (legal, 0 bat runs, counts as ball faced)
//   => 6 runs off 3 balls faced => SR 200.0 (tie with A. Sharma!)
// V. Iyer (0 balls faced — only faced a wide):
//   seq 8: wide (1 extra, excluded from balls faced!)
const FIXTURE_BALLS: BallDoc[] = [
  makeBall({ seq: 1, over: 1, ball: 1, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 4, totalRuns: 4 }),
  makeBall({ seq: 2, over: 1, ball: 2, legal: false, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 0, extraType: 'wide', extraRuns: 1, totalRuns: 1 }),
  makeBall({ seq: 3, over: 1, ball: 2, legal: false, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 2, extraType: 'noball', extraRuns: 1, totalRuns: 3 }),
  makeBall({ seq: 4, over: 1, ball: 2, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 0, totalRuns: 0 }),
  makeBall({ seq: 5, over: 1, ball: 3, striker: 'R. Kulkarni', bowler: 'M. Starc', batRuns: 6, totalRuns: 6 }),
  makeBall({ seq: 6, over: 1, ball: 4, striker: 'R. Kulkarni', bowler: 'M. Starc', batRuns: 0, totalRuns: 0 }),
  makeBall({ seq: 7, over: 1, ball: 5, striker: 'R. Kulkarni', bowler: 'M. Starc', batRuns: 0, extraType: 'bye', extraRuns: 1, totalRuns: 1 }),
  makeBall({ seq: 8, over: 1, ball: 6, legal: false, striker: 'V. Iyer', bowler: 'M. Starc', batRuns: 0, extraType: 'wide', extraRuns: 1, totalRuns: 1 }),
];

async function routeWithRules(question: string) {
  return routeAskQuestion(question, {
    rawInvoker: async () => {
      throw new Error('force rules fallback');
    },
  });
}

test('routes and computes individual player strike rate excluding wides and including no-balls', async () => {
  const phrasings = [
    'What is the strike rate of A. Sharma?',
    "What is A. Sharma's strike rate?",
    'What is A. Sharma strike rate?',
  ];
  for (const q of phrasings) {
    const { parsed, routerSource } = await routeWithRules(q);
    assert.equal(routerSource, 'rules');
    assert.equal(parsed.intent, 'strike_rate');
    assert.equal(parsed.strikeRateMode, 'player');

    const res = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
    assert.equal(res.refused, false);
    assert.equal(res.source, 'computed');
    assert.match(res.answer, /A\. Sharma/);
    assert.match(res.answer, /200\.0/);
    assert.match(res.answer, /6 runs off 3 balls/);
    assert.deepEqual(res.evidenceSeqs, [1, 3, 4]);
    assert.doesNotMatch(res.answer, /NaN|Infinity/);
  }
});

test('routes and handles highest/best strike rate ties with grounded evidenceSeqs', async () => {
  for (const q of ['What is the highest strike rate?', 'Who has the best strike rate?']) {
    const { parsed } = await routeWithRules(q);
    assert.equal(parsed.intent, 'strike_rate');
    assert.equal(parsed.strikeRateMode, 'highest');

    const res = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
    assert.equal(res.refused, false);
    assert.match(res.answer, /Tie for highest strike rate at 200\.0/);
    assert.match(res.answer, /A\. Sharma/);
    assert.match(res.answer, /R\. Kulkarni/);
    assert.deepEqual(res.evidenceSeqs, [1, 3, 4, 5, 6, 7]);
  }
});

test('routes and answers top batter strike rate cleanly', async () => {
  const { parsed } = await routeWithRules("What is the top batter's strike rate?");
  assert.equal(parsed.intent, 'strike_rate');
  assert.equal(parsed.strikeRateMode, 'top_batter');

  const res = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(res.refused, false);
  assert.match(res.answer, /Top batter A\. Sharma/);
  assert.match(res.answer, /200\.0/);
  assert.deepEqual(res.evidenceSeqs, [1, 3, 4]);
});

test('compares two players strike rates including tie and leader margin', async () => {
  const { parsed } = await routeWithRules('Compare the strike rates of A. Sharma and R. Kulkarni');
  assert.equal(parsed.intent, 'strike_rate');
  assert.equal(parsed.strikeRateMode, 'compare');

  const tieRes = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(tieRes.refused, false);
  assert.match(tieRes.answer, /A\. Sharma: SR 200\.0/);
  assert.match(tieRes.answer, /R\. Kulkarni: SR 200\.0/);
  assert.match(tieRes.answer, /tied/i);
  assert.deepEqual(tieRes.evidenceSeqs, [1, 3, 4, 5, 6, 7]);

  // Add a 4 off 1 legal ball for R. Kulkarni -> 10 off 4 = SR 250.0 vs 200.0 (margin 50.0).
  const ballsWithLead = [
    ...FIXTURE_BALLS,
    makeBall({ seq: 9, over: 1, ball: 6, striker: 'R. Kulkarni', bowler: 'M. Starc', batRuns: 4, totalRuns: 4 }),
  ];
  const leadRes = computeGroundedAnswer(parsed, ballsWithLead, TEAMS, 5);
  assert.equal(leadRes.refused, false);
  assert.match(leadRes.answer, /R\. Kulkarni leads by 50\.0/);
});

test('handles zero balls faced safely without NaN or Infinity', async () => {
  const { parsed } = await routeWithRules("What is V. Iyer's strike rate?");
  const res = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(res.refused, false);
  assert.match(res.answer, /0 balls/);
  assert.doesNotMatch(res.answer, /NaN|Infinity/);

  // Only wides faced by all batters
  const widesOnly = [
    makeBall({ seq: 1, over: 1, ball: 1, legal: false, striker: 'V. Iyer', bowler: 'M. Starc', extraType: 'wide', extraRuns: 1, totalRuns: 1 }),
  ];
  const highestRes = computeGroundedAnswer({ intent: 'strike_rate', strikeRateMode: 'highest' }, widesOnly, TEAMS, 5);
  assert.equal(highestRes.refused, true);
  assert.doesNotMatch(highestRes.answer, /NaN|Infinity/);
});

test('refuses unknown players safely in both single and comparison strike-rate queries', async () => {
  const single = await routeWithRules('What is the strike rate of Z. Phantom?');
  const singleRes = computeGroundedAnswer(single.parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(singleRes.refused, true);
  assert.equal(singleRes.source, 'refused');
  assert.deepEqual(singleRes.evidenceSeqs, []);

  const cmp = await routeWithRules('Compare the strike rates of A. Sharma and Z. Phantom');
  const cmpRes = computeGroundedAnswer(cmp.parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(cmpRes.refused, true);
  assert.equal(cmpRes.source, 'refused');
  assert.deepEqual(cmpRes.evidenceSeqs, []);
});

test('preserves historical/external scope guard on strike-rate questions', async () => {
  const { parsed, routerSource } = await routeAskQuestion("What was Virat Kohli's strike rate in the 2023 IPL?");
  assert.equal(routerSource, 'guard');
  assert.equal(parsed.intent, 'unsupported');
  const res = computeGroundedAnswer(parsed, FIXTURE_BALLS, TEAMS, 5);
  assert.equal(res.refused, true);
  assert.equal(res.source, 'refused');
});

test('upgrades AI unsupported response deterministically when question asks about strike rate', async () => {
  const { parsed, routerSource } = await routeAskQuestion('Who has the highest strike rate?', {
    rawInvoker: async () => JSON.stringify({ intent: 'unsupported' }),
  });
  assert.equal(routerSource, 'rules');
  assert.equal(parsed.intent, 'strike_rate');
  assert.equal(parsed.strikeRateMode, 'highest');
});

test('supports bare player strike-rate queries and formats singular 1 run off 1 ball', async () => {
  for (const q of ['A. Sharma strike rate', "A. Sharma's SR"]) {
    const { parsed } = await routeWithRules(q);
    assert.equal(parsed.intent, 'strike_rate');
    assert.equal(parsed.strikeRateMode, 'player');
    assert.equal(parsed.playerQuery, 'a. sharma');
  }

  const singleBallFixture: BallDoc[] = [
    makeBall({ seq: 1, over: 1, ball: 1, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 1, totalRuns: 1 }),
  ];
  const res = computeGroundedAnswer(
    { intent: 'strike_rate', strikeRateMode: 'player', playerQuery: 'a. sharma' },
    singleBallFixture,
    TEAMS,
    5,
  );
  assert.equal(res.refused, false);
  assert.match(res.answer, /1 run off 1 ball\b/);
  assert.doesNotMatch(res.answer, /1 runs|1 balls/);
});

test('includes representative evidenceSeqs for BOTH batters when combined deliveries exceed 16 in compare and highest tie', async () => {
  // Batter A faces 10 balls (seq 1..10), scoring 20 runs -> SR 200.0
  // Batter B faces 12 balls (seq 11..22), scoring 24 runs -> SR 200.0 (tie! 22 total balls > 16)
  const balls: BallDoc[] = [];
  for (let seq = 1; seq <= 10; seq += 1) {
    balls.push(
      makeBall({ seq, over: Math.floor((seq - 1) / 6) + 1, ball: ((seq - 1) % 6) + 1, striker: 'A. Sharma', bowler: 'M. Starc', batRuns: 2, totalRuns: 2 }),
    );
  }
  for (let seq = 11; seq <= 22; seq += 1) {
    balls.push(
      makeBall({ seq, over: Math.floor((seq - 1) / 6) + 1, ball: ((seq - 1) % 6) + 1, striker: 'R. Kulkarni', bowler: 'M. Starc', batRuns: 2, totalRuns: 2 }),
    );
  }

  const cmpRes = computeGroundedAnswer(
    { intent: 'strike_rate', strikeRateMode: 'compare', playerQuery: 'a. sharma', playerQuery2: 'r. kulkarni' },
    balls,
    TEAMS,
    5,
  );
  assert.equal(cmpRes.refused, false);
  assert.equal(cmpRes.evidenceSeqs.some((s) => s >= 1 && s <= 10), true, 'compare must retain A. Sharma seqs');
  assert.equal(cmpRes.evidenceSeqs.some((s) => s >= 11 && s <= 22), true, 'compare must retain R. Kulkarni seqs');

  const tieRes = computeGroundedAnswer(
    { intent: 'strike_rate', strikeRateMode: 'highest' },
    balls,
    TEAMS,
    5,
  );
  assert.equal(tieRes.refused, false);
  assert.match(tieRes.answer, /Tie for highest strike rate at 200\.0/);
  assert.equal(tieRes.evidenceSeqs.some((s) => s >= 1 && s <= 10), true, 'tie must retain A. Sharma seqs');
  assert.equal(tieRes.evidenceSeqs.some((s) => s >= 11 && s <= 22), true, 'tie must retain R. Kulkarni seqs');
});

