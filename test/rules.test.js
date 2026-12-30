// Unit tests for the pure warning/card rules. No dependencies, no framework:
//   node --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');

const {
  cardForWarnings,
  warningCountLabel,
  warningMessage,
  answerCountLabel,
  usedWordCountLabel,
  eliminatedRoundLabel,
  roundDroppedMessage,
  eliminationReasonMessage,
  rankPlayers,
  partitionScoreboardPlayers,
  deriveGameState,
  undoLastEntry,
  editLastEntry,
  capitalize,
  validatePlayerNames,
  classifyAnswer,
  evaluateModeratorAccept,
  evaluateModeratorOverride,
  describeEntry,
  winnerHeadline,
  SWEAR_PRICES,
  swearCountLabel,
  fineForAnswer,
  deriveSwearJar,
  formatTopDonorsLine,
  formatMostExpensiveLine
} = require('../js/rules.js');
const { matchAnswer, normalize, hasLetters } = require('../js/matching.js');
const { defaultCategories } = require('../js/categories.js');

const CITIES = defaultCategories()[0].answers;
const MOD_DEPS = { match: (w) => matchAnswer(w, CITIES), normalize, hasLetters };

test('cardForWarnings maps a warning count to a card', () => {
  assert.equal(cardForWarnings(0), 'none');
  assert.equal(cardForWarnings(1), 'yellow');
  assert.equal(cardForWarnings(2), 'red');
  assert.equal(cardForWarnings(3), 'red', 'red stays red past two');
});

test('the second warning is where a player is out', () => {
  // The gameplay rule in one place: warning 2 is the red card / elimination.
  assert.equal(cardForWarnings(1), 'yellow');
  assert.equal(cardForWarnings(2), 'red');
});

test('warningCountLabel uses the Finnish singular only at exactly one', () => {
  assert.equal(warningCountLabel(0), '0 varoitusta');
  assert.equal(warningCountLabel(1), '1 varoitus');
  assert.equal(warningCountLabel(2), '2 varoitusta');
  assert.equal(warningCountLabel(3), '3 varoitusta');
});

test('warningMessage appends the yellow card phrase at one warning', () => {
  assert.equal(warningMessage('Väärä vastaus!', 1), 'Väärä vastaus! Keltainen kortti.');
});

test('warningMessage appends the red card phrase, and elimination, at two', () => {
  assert.equal(warningMessage('Väärä vastaus!', 2), 'Väärä vastaus! Punainen kortti — pois pelistä.');
});

test('warningMessage does not claim elimination while the player may still be reinstated', () => {
  const msg = warningMessage('Aika loppui!', 2, false);
  assert.match(msg, /Punainen kortti/);
  assert.doesNotMatch(msg, /pois pelistä/);
});

test('warningMessage keeps the caller-supplied reason prefix intact', () => {
  assert.equal(warningMessage('Aika loppui!', 1), 'Aika loppui! Keltainen kortti.');
  assert.equal(warningMessage('Helsinki on jo sanottu!', 2), 'Helsinki on jo sanottu! Punainen kortti — pois pelistä.');
});

test('answerCountLabel uses the Finnish singular only at exactly one', () => {
  assert.equal(answerCountLabel(0), '0 vastausta');
  assert.equal(answerCountLabel(1), '1 vastaus');
  assert.equal(answerCountLabel(2), '2 vastausta');
  assert.equal(answerCountLabel(10), '10 vastausta');
});

test('usedWordCountLabel uses the Finnish singular only at exactly one', () => {
  assert.equal(usedWordCountLabel(0), '0 sanaa sanottu');
  assert.equal(usedWordCountLabel(1), '1 sana sanottu');
  assert.equal(usedWordCountLabel(2), '2 sanaa sanottu');
  assert.equal(usedWordCountLabel(15), '15 sanaa sanottu');
});

test('eliminatedRoundLabel formats the round a player dropped out in Finnish', () => {
  assert.equal(eliminatedRoundLabel(2), 'Putosi kierroksella 2');
  assert.equal(eliminatedRoundLabel(5), 'Putosi kierroksella 5');
});

test('roundDroppedMessage formats singular and plural Finnish dropout notices', () => {
  assert.equal(roundDroppedMessage([]), '');
  assert.equal(roundDroppedMessage(['Anna']), 'Anna putosi pelistä.');
  assert.equal(roundDroppedMessage(['Anna', 'Mikko']), 'Anna ja Mikko putosivat pelistä.');
  assert.equal(roundDroppedMessage(['Anna', 'Mikko', 'Liisa']), 'Anna, Mikko ja Liisa putosivat pelistä.');
});

test('eliminationReasonMessage pairs the player name with the red card reason', () => {
  assert.equal(
    eliminationReasonMessage('Mikko', 'Aika loppui!', 2),
    'Mikko: Aika loppui! Punainen kortti — pois pelistä.'
  );
  assert.equal(
    eliminationReasonMessage('Anna', 'Helsinki on jo sanottu!', 2),
    'Anna: Helsinki on jo sanottu! Punainen kortti — pois pelistä.'
  );
});

test('rankPlayers puts the winner first and eliminated players in reverse elimination order', () => {
  const input = [
    { name: 'Anna', warnings: 2, eliminated: true, eliminatedAt: 1, answers: ['helsinki'] },
    { name: 'Mikko', warnings: 1, eliminated: false, eliminatedAt: null, answers: ['turku', 'tampere'] },
    { name: 'Liisa', warnings: 2, eliminated: true, eliminatedAt: 2, answers: ['oulu', 'vaasa'] }
  ];
  const ranked = rankPlayers(input);
  assert.deepEqual(ranked.map(p => p.name), ['Mikko', 'Liisa', 'Anna']);
  // Does not mutate the original player array.
  assert.deepEqual(input.map(p => p.name), ['Anna', 'Mikko', 'Liisa']);
});

test('rankPlayers breaks ties among surviving players by answer count then fewer warnings', () => {
  const input = [
    { name: 'Anna', warnings: 1, eliminated: false, eliminatedAt: null, answers: ['helsinki', 'turku'] },
    { name: 'Mikko', warnings: 0, eliminated: false, eliminatedAt: null, answers: ['oulu', 'vaasa'] },
    { name: 'Liisa', warnings: 1, eliminated: false, eliminatedAt: null, answers: ['tampere', 'lahti', 'kotka'] }
  ];
  const ranked = rankPlayers(input);
  assert.deepEqual(ranked.map(p => p.name), ['Liisa', 'Mikko', 'Anna']);
});

test('partitionScoreboardPlayers keeps undecided red-carded players active until the round closes', () => {
  const bad = (round, playerIndex) => ({ round, playerIndex, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' });
  const ok = (round, playerIndex, canonical) => ({ round, playerIndex, outcome: 'ok', raw: canonical, canonical });
  const names = ['Anna', 'Mikko', 'Liisa'];

  // Round 1: Anna and Mikko yellow, Liisa ok -> all active, none eliminated
  const r1 = [bad(1, 0), bad(1, 1), ok(1, 2, 'helsinki')];
  const p1 = partitionScoreboardPlayers(deriveGameState(names, r1, 10));
  assert.deepEqual(p1.active.map(e => e.player.name), ['Anna', 'Mikko', 'Liisa']);
  assert.equal(p1.active.some(e => e.isUndecided), false);
  assert.deepEqual(p1.eliminated, []);

  // Round 2 mid-round: Anna red, still undecided -> stays active
  const r2Mid = [...r1, bad(2, 0)];
  const p2Mid = partitionScoreboardPlayers(deriveGameState(names, r2Mid, 10));
  assert.deepEqual(p2Mid.active.map(e => [e.player.name, e.isUndecided]), [
    ['Anna', true],
    ['Mikko', false],
    ['Liisa', false]
  ]);
  assert.deepEqual(p2Mid.eliminated, []);

  // Round 2 finishes with Anna out and Mikko/Liisa surviving -> Anna drops to eliminated
  const r2End = [...r2Mid, ok(2, 1, 'turku'), ok(2, 2, 'oulu')];
  const p2End = partitionScoreboardPlayers(deriveGameState(names, r2End, 10));
  assert.deepEqual(p2End.active.map(e => e.player.name), ['Mikko', 'Liisa']);
  assert.deepEqual(p2End.eliminated.map(e => e.player.name), ['Anna']);
});

test('partitionScoreboardPlayers orders confirmed dropouts most-recently-eliminated first and keeps them out during sudden death', () => {
  const bad = (round, playerIndex) => ({ round, playerIndex, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' });
  const ok = (round, playerIndex, canonical) => ({ round, playerIndex, outcome: 'ok', raw: canonical, canonical });
  const names = ['Anna', 'Mikko', 'Liisa', 'Kalle'];

  const history = [
    // R1: all yellow
    bad(1, 0), bad(1, 1), bad(1, 2), bad(1, 3),
    // R2: Anna out (eliminatedAt 1), others survive
    bad(2, 0), ok(2, 1, 'helsinki'), ok(2, 2, 'turku'), ok(2, 3, 'oulu'),
    // R3: Mikko out (eliminatedAt 2), Liisa and Kalle survive
    bad(3, 1), ok(3, 2, 'vaasa'), ok(3, 3, 'pori'),
    // R4: Liisa and Kalle both red -> sudden death for them only; Anna and Mikko stay eliminated
    bad(4, 2), bad(4, 3)
  ];
  const partitioned = partitionScoreboardPlayers(deriveGameState(names, history, 10));
  assert.deepEqual(partitioned.active.map(e => [e.player.name, e.isUndecided]), [
    ['Liisa', false],
    ['Kalle', false]
  ]);
  assert.deepEqual(partitioned.eliminated.map(e => [e.player.name, e.index]), [
    ['Mikko', 1],
    ['Anna', 0]
  ]);
});

test('partitionScoreboardPlayers treats final-round eliminations as confirmed on game over', () => {
  const bad = (round, playerIndex) => ({ round, playerIndex, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' });
  const ok = (round, playerIndex, canonical) => ({ round, playerIndex, outcome: 'ok', raw: canonical, canonical });
  const history = [
    bad(1, 0), ok(1, 1, 'helsinki'),
    bad(2, 0), ok(2, 1, 'turku')
  ];
  const partitioned = partitionScoreboardPlayers(deriveGameState(['Anna', 'Mikko'], history, 10));
  assert.deepEqual(partitioned.active.map(e => e.player.name), ['Mikko']);
  assert.deepEqual(partitioned.eliminated.map(e => e.player.name), ['Anna']);
});

// ---------- HISTORY-REPLAY ROUND ENGINE ----------

test('deriveGameState starts at round 1 with isNewRound true and all players in queue', () => {
  const state = deriveGameState(['Anna', 'Mikko'], [], 10);
  assert.equal(state.round, 1);
  assert.equal(state.suddenDeath, false);
  assert.equal(state.isNewRound, true);
  assert.equal(state.currentIndex, 0);
  assert.deepEqual(state.roundQueue, [0, 1]);
  assert.equal(state.gameOver, false);
  assert.equal(state.endReason, null);
  assert.equal(state.usedAnswers.size, 0);
  assert.equal(state.players.length, 2);
});

test('deriveGameState finishes the full round when a player gets a red card mid-round (2 players)', () => {
  const history = [
    // Round 1: Anna yellow, Mikko ok
    { round: 1, playerIndex: 0, outcome: 'invalid', raw: 'foo', canonical: null, reasonPrefix: '"foo" ei kelpaa tässä kategoriassa!' },
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    // Round 2: Anna red card — Mikko still gets to finish Round 2!
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' }
  ];

  const midRound = deriveGameState(['Anna', 'Mikko'], history, 10);
  assert.equal(midRound.gameOver, false, 'round must complete before ending the game');
  assert.equal(midRound.round, 2);
  assert.equal(midRound.isNewRound, false);
  assert.equal(midRound.currentIndex, 1);
  assert.equal(midRound.players[0].warnings, 2);
  assert.equal(midRound.players[0].eliminated, true);
  assert.equal(midRound.players[0].eliminatedRound, 2);

  // Mikko finishes Round 2 with a valid answer -> game ends with Mikko winning.
  const endState = deriveGameState(['Anna', 'Mikko'], [
    ...history,
    { round: 2, playerIndex: 1, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ], 10);
  assert.equal(endState.gameOver, true);
  assert.equal(endState.endReason, 'eliminations');
  assert.equal(endState.players[1].eliminated, false);
  assert.equal(endState.players[1].eliminatedRound, null);
  assert.deepEqual(endState.lastEliminationReasons, [
    'Anna: Aika loppui! Punainen kortti — pois pelistä.'
  ]);
});

test('deriveGameState finishes the full round in a 3-player game when two players get red cards', () => {
  const history = [
    // Round 1: Anna and Mikko get yellow, Liisa ok
    { round: 1, playerIndex: 0, outcome: 'invalid', raw: 'x', canonical: null, reasonPrefix: '"x" ei kelpaa!' },
    { round: 1, playerIndex: 1, outcome: 'invalid', raw: 'y', canonical: null, reasonPrefix: '"y" ei kelpaa!' },
    { round: 1, playerIndex: 2, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    // Round 2: Anna red, Mikko red -> Liisa still gets her turn
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 2, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' }
  ];

  const midRound = deriveGameState(['Anna', 'Mikko', 'Liisa'], history, 10);
  assert.equal(midRound.gameOver, false);
  assert.equal(midRound.currentIndex, 2);
  assert.equal(midRound.round, 2);

  const endState = deriveGameState(['Anna', 'Mikko', 'Liisa'], [
    ...history,
    { round: 2, playerIndex: 2, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ], 10);
  assert.equal(endState.gameOver, true);
  assert.equal(endState.endReason, 'eliminations');
  assert.equal(endState.lastEliminationReasons.length, 2);
  assert.equal(endState.players[2].eliminated, false);
});

test('deriveGameState triggers sudden death when all active players get a red card in the same round', () => {
  const history = [
    // Round 1: both get yellow
    { round: 1, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 1, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    // Round 2: both get red in the same round
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 2, playerIndex: 1, outcome: 'invalid', raw: 'zzz', canonical: null, reasonPrefix: '"zzz" ei kelpaa!' }
  ];

  const state = deriveGameState(['Anna', 'Mikko'], history, 10);
  assert.equal(state.gameOver, false);
  assert.equal(state.suddenDeath, true);
  assert.equal(state.round, 3);
  assert.equal(state.isNewRound, true);
  assert.equal(state.currentIndex, 0);
  assert.deepEqual(state.roundQueue, [0, 1]);
  assert.equal(state.players[0].warnings, 1);
  assert.equal(state.players[0].eliminated, false);
  assert.equal(state.players[0].eliminatedAt, null);
  assert.equal(state.players[0].eliminatedRound, null);
  assert.equal(state.players[1].warnings, 1);
  assert.equal(state.players[1].eliminated, false);
  assert.equal(state.players[1].eliminatedAt, null);
  assert.equal(state.players[1].eliminatedRound, null);

  // Round 3 (sudden death): Anna survives, Mikko gets red -> Anna wins!
  const afterSD = deriveGameState(['Anna', 'Mikko'], [
    ...history,
    { round: 3, playerIndex: 0, outcome: 'ok', raw: 'oulu', canonical: 'oulu', reasonPrefix: null },
    { round: 3, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' }
  ], 10);
  assert.equal(afterSD.gameOver, true);
  assert.equal(afterSD.endReason, 'eliminations');
  assert.equal(afterSD.players[0].eliminated, false);
  assert.equal(afterSD.players[1].eliminated, true);
});

test('deriveGameState sudden death only reinstates players who entered that round', () => {
  const history = [
    // Round 1: Anna yellow, Mikko yellow, Liisa yellow
    { round: 1, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 1, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 1, playerIndex: 2, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    // Round 2: Anna red (eliminated), Mikko ok, Liisa ok -> Round 3 has [Mikko, Liisa]
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 2, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    { round: 2, playerIndex: 2, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null },
    // Round 3: both Mikko and Liisa get red -> sudden death for Mikko & Liisa only; Anna stays eliminated
    { round: 3, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 3, playerIndex: 2, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' }
  ];

  const state = deriveGameState(['Anna', 'Mikko', 'Liisa'], history, 10);
  assert.equal(state.gameOver, false);
  assert.equal(state.suddenDeath, true);
  assert.equal(state.round, 4);
  assert.deepEqual(state.roundQueue, [1, 2]);
  assert.equal(state.players[0].eliminated, true);
  assert.equal(state.players[0].eliminatedRound, 2);
  assert.equal(state.players[1].eliminated, false);
  assert.equal(state.players[1].warnings, 1);
  assert.equal(state.players[1].eliminatedRound, null);
  assert.equal(state.players[2].eliminated, false);
  assert.equal(state.players[2].warnings, 1);
  assert.equal(state.players[2].eliminatedRound, null);
});

test('deriveGameState ends immediately when all category answers are exhausted', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ];
  const state = deriveGameState(['Anna', 'Mikko'], history, 2);
  assert.equal(state.gameOver, true);
  assert.equal(state.endReason, 'all_answered');
});

test('deriveGameState detects isNewRound at round boundaries', () => {
  const h1 = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null }
  ];
  assert.equal(deriveGameState(['Anna', 'Mikko'], h1, 10).isNewRound, false);

  const h2 = [
    ...h1,
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ];
  const s2 = deriveGameState(['Anna', 'Mikko'], h2, 10);
  assert.equal(s2.round, 2);
  assert.equal(s2.isNewRound, true);
  assert.equal(s2.currentIndex, 0);
});

test('a red card is undecided until the round closes', () => {
  // An all-red round reinstates everyone, so nobody is out before it ends.
  const bad = (round, playerIndex) => ({ round, playerIndex, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' });
  const ok = (round, playerIndex, canonical) => ({ round, playerIndex, outcome: 'ok', raw: canonical, canonical });
  const midRound = [bad(1, 0), bad(1, 1), bad(1, 2), bad(2, 0)];
  const undecided = history => deriveGameState(['A', 'B', 'C'], history, 10).undecidedEliminations;

  assert.deepEqual(undecided(midRound), [0]);
  assert.deepEqual(undecided([...midRound, bad(2, 1), bad(2, 2)]), [], 'sudden death: reinstated');
  assert.deepEqual(undecided([...midRound, ok(2, 1, 'turku'), ok(2, 2, 'pori')]), [], 'round closed with survivors: out');
  assert.deepEqual(undecided([...midRound, bad(2, 1), ok(2, 2, 'pori')]), [], 'game over: out');
});

test('undoLastEntry rewinds multiple turns across round boundaries cleanly', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    { round: 1, playerIndex: 1, outcome: 'invalid', raw: 'foo', canonical: null, reasonPrefix: '"foo" ei kelpaa!' },
    { round: 2, playerIndex: 0, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ];

  // Undo 1 step: back to start of round 2, player 0, 'turku' freed
  const h1 = undoLastEntry(history);
  assert.equal(h1.length, 2);
  assert.equal(history.length, 3, 'original history is not mutated');
  const s1 = deriveGameState(['Anna', 'Mikko'], h1, 10);
  assert.equal(s1.round, 2);
  assert.equal(s1.isNewRound, true);
  assert.equal(s1.currentIndex, 0);
  assert.equal(s1.usedAnswers.has('turku'), false);

  // Undo 2nd step: back to round 1, player 1, Mikko's warning removed
  const h2 = undoLastEntry(h1);
  const s2 = deriveGameState(['Anna', 'Mikko'], h2, 10);
  assert.equal(s2.round, 1);
  assert.equal(s2.isNewRound, false);
  assert.equal(s2.currentIndex, 1);
  assert.equal(s2.players[1].warnings, 0);
});

test('editLastEntry flips invalid/timeout to ok (reinstates red-carded player and records answer)', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    { round: 2, playerIndex: 0, outcome: 'invalid', raw: 'porvoossa', canonical: null, reasonPrefix: '"porvoossa" ei kelpaa!' }
  ];
  // Before edit: Anna has red card
  const before = deriveGameState(['Anna', 'Mikko'], history, 10);
  assert.equal(before.players[0].warnings, 2);
  assert.equal(before.players[0].eliminated, true);

  // Flip to ok (e.g. matched canonical or moderator override)
  const edited = editLastEntry(history, { outcome: 'ok', canonical: 'porvoo', reasonPrefix: null });
  const after = deriveGameState(['Anna', 'Mikko'], edited, 10);
  assert.equal(after.players[0].warnings, 1);
  assert.equal(after.players[0].eliminated, false);
  assert.equal(after.players[0].eliminatedAt, null);
  assert.equal(after.players[0].eliminatedRound, null);
  assert.equal(after.usedAnswers.has('porvoo'), true);
  assert.deepEqual(after.players[0].answers, ['porvoo']);
  assert.equal(after.currentIndex, 1);
});

test('editLastEntry flips ok to invalid (frees answer and applies warning/card)', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null }
  ];
  const edited = editLastEntry(history, {
    outcome: 'invalid',
    canonical: null,
    reasonPrefix: '"helsinki" merkittiin vääräksi!'
  });
  const after = deriveGameState(['Anna', 'Mikko'], edited, 10);
  assert.equal(after.usedAnswers.has('helsinki'), false);
  assert.deepEqual(after.players[0].answers, []);
  assert.equal(after.players[0].warnings, 1);
  assert.equal(after.currentIndex, 1);
});

test('undoLastEntry and editLastEntry handle empty history safely', () => {
  assert.deepEqual(undoLastEntry([]), []);
  assert.deepEqual(editLastEntry([], { outcome: 'ok' }), []);
});

test('multi-step undo from a finished game reopens the game and reinstates eliminated player', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null },
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null, reasonPrefix: 'Aika loppui!' },
    { round: 2, playerIndex: 1, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ];
  const finished = deriveGameState(['Anna', 'Mikko'], history, 10);
  assert.equal(finished.gameOver, true);

  // Undo Mikko's final turn, then Anna's red-card turn.
  const reopened = deriveGameState(['Anna', 'Mikko'], undoLastEntry(undoLastEntry(history)), 10);
  assert.equal(reopened.gameOver, false);
  assert.equal(reopened.round, 2);
  assert.equal(reopened.currentIndex, 0);
  assert.equal(reopened.players[0].eliminated, false);
  assert.equal(reopened.players[0].warnings, 1);
  assert.equal(reopened.usedAnswers.has('turku'), false);
});

test('deriveGameState excludes moderator overrides from category exhaustion count but keeps them in usedAnswers', () => {
  const history = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'Ahvenanmaa', canonical: 'ahvenanmaa', reasonPrefix: null, override: true },
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki', reasonPrefix: null }
  ];
  // Category has 2 listed answers: 1 override + 1 listed answer must NOT end the game.
  const mid = deriveGameState(['Anna', 'Mikko'], history, 2);
  assert.equal(mid.gameOver, false, 'override answer should not count toward listed category exhaustion');
  assert.equal(mid.usedAnswers.has('ahvenanmaa'), true, 'override answer stays in usedAnswers for duplicate checks');
  assert.equal(mid.usedAnswers.has('helsinki'), true);

  // Saying the 2nd listed answer exhausts the category and ends the game.
  const end = deriveGameState(['Anna', 'Mikko'], [
    ...history,
    { round: 2, playerIndex: 0, outcome: 'ok', raw: 'turku', canonical: 'turku', reasonPrefix: null }
  ], 2);
  assert.equal(end.gameOver, true);
  assert.equal(end.endReason, 'all_answered');
});

// ---------- EXTRACTED GAME HELPERS (FINDINGS.md E & J) ----------

test('capitalize uppercases the first character including Finnish letters', () => {
  assert.equal(capitalize('helsinki'), 'Helsinki');
  assert.equal(capitalize('ähtäri'), 'Ähtäri');
  assert.equal(capitalize(''), '');
});

test('validatePlayerNames trims blanks and rejects fewer than two or duplicate names', () => {
  for(const tooFew of [[], ['Anna'], ['Anna', '   ']]){
    assert.deepEqual(validatePlayerNames(tooFew), {
      names: tooFew.map(n => n.trim()).filter(Boolean),
      error: 'Kirjoita vähintään kahden pelaajan nimet.'
    });
  }
  for(const dup of [
    ['Anna', 'Anna'],
    ['Anna', ' Anna '],
    ['Anna', 'anna'],
    ['Äiti', 'Äiti'.normalize('NFD')]
  ]){
    assert.equal(validatePlayerNames(dup).error, 'Jokaisella pelaajalla pitää olla eri nimi.');
  }
  assert.deepEqual(validatePlayerNames([' Anna ', '', 'Mikko']), {
    names: ['Anna', 'Mikko'],
    error: null
  });
});

test('classifyAnswer maps invalid, duplicate, and valid answers to history entry fields', () => {
  const used = new Set(['helsinki']);
  assert.deepEqual(classifyAnswer('foo', null, used), {
    outcome: 'invalid',
    raw: 'foo',
    canonical: null,
    reasonPrefix: '"foo" ei ole tämän kategorian listalla.'
  });
  assert.deepEqual(classifyAnswer('Helsingissä', 'helsinki', used), {
    outcome: 'duplicate',
    raw: 'Helsingissä',
    canonical: null,
    reasonPrefix: 'Helsinki on jo sanottu!'
  });
  assert.deepEqual(classifyAnswer('Turussa', 'turku', used), {
    outcome: 'ok',
    raw: 'Turussa',
    canonical: 'turku',
    reasonPrefix: null
  });
});

test('evaluateModeratorAccept handles empty, matched, duplicate, letterless, and off-list inputs', () => {
  const used = new Set(['helsinki', 'vanha']);

  assert.deepEqual(evaluateModeratorAccept('   ', used, MOD_DEPS), {
    status: 'reject',
    message: 'Kirjoita ensin, mitä pelaaja sanoi.'
  });
  assert.deepEqual(evaluateModeratorAccept('Turussa', used, MOD_DEPS), {
    status: 'accept',
    entryPatch: {
      outcome: 'ok',
      raw: 'Turussa',
      canonical: 'turku',
      reasonPrefix: null,
      override: false
    },
    message: 'Turku merkitty oikeaksi.'
  });
  assert.deepEqual(evaluateModeratorAccept('Helsingissä', used, MOD_DEPS), {
    status: 'reject',
    message: 'Helsinki on jo sanottu — ei voida hyväksyä.'
  });
  for(const bad of ['-', '123-456', ' - ']){
    assert.deepEqual(evaluateModeratorAccept(bad, used, MOD_DEPS), {
      status: 'reject',
      message: 'Vastauksessa pitää olla kirjaimia.'
    });
  }
  assert.deepEqual(evaluateModeratorAccept('Vanha', used, MOD_DEPS), {
    status: 'reject',
    message: 'Vanha on jo sanottu — ei voida hyväksyä.'
  });
  assert.deepEqual(evaluateModeratorAccept('  Ahvenanmaa  ', used, MOD_DEPS), {
    status: 'needs_override',
    pendingText: 'Ahvenanmaa',
    message: '"Ahvenanmaa" ei ole kategorian listalla. Voit hyväksyä sen silti.'
  });
});

test('evaluateModeratorOverride accepts unused text with letters and rejects invalid or duplicate text', () => {
  const used = new Set(['ahvenanmaa']);

  assert.deepEqual(evaluateModeratorOverride('Uusi paikka', used, { normalize, hasLetters }), {
    status: 'accept',
    entryPatch: {
      outcome: 'ok',
      raw: 'Uusi paikka',
      canonical: 'uusi paikka',
      reasonPrefix: null,
      override: true
    },
    message: '"Uusi paikka" hyväksytty poikkeuksena.'
  });
  for(const bad of ['', '-', '123-456', 'Ahvenanmaa']){
    assert.deepEqual(evaluateModeratorOverride(bad, used, { normalize, hasLetters }), {
      status: 'reject',
      message: 'Vastausta ei voi hyväksyä (tyhjä tai jo sanottu).'
    });
  }
});

test('describeEntry formats all turn outcomes and falls back to ? for missing players', () => {
  const names = ['Anna', 'Mikko'];
  assert.equal(
    describeEntry({ round: 2, playerIndex: 0, outcome: 'ok', raw: 'helsingissä', canonical: 'helsinki' }, names),
    'Kierros 2 — Anna: Hyväksytty (Helsinki)'
  );
  assert.equal(
    describeEntry({ round: 1, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null }, names),
    'Kierros 1 — Mikko: Aika loppui (varoitus)'
  );
  assert.equal(
    describeEntry({ round: 3, playerIndex: 0, outcome: 'duplicate', raw: 'turku', canonical: null }, names),
    'Kierros 3 — Anna: Toistettu vastaus: "turku" (varoitus)'
  );
  assert.equal(
    describeEntry({ round: 1, playerIndex: 5, outcome: 'invalid', raw: 'foo', canonical: null }, names),
    'Kierros 1 — ?: Hylätty vastaus: "foo" (varoitus)'
  );
});

test('winnerHeadline formats elimination and all_answered endings', () => {
  assert.equal(
    winnerHeadline({
      endReason: 'eliminations',
      players: [{ name: 'Anna', eliminated: false }, { name: 'Mikko', eliminated: true }]
    }),
    'Anna voitti!'
  );
  assert.equal(
    winnerHeadline({
      endReason: 'all_answered',
      players: [{ name: 'Anna', eliminated: false }, { name: 'Mikko', eliminated: true }]
    }),
    'Anna voitti! Kaikki vastaukset sanottu.'
  );
  assert.equal(
    winnerHeadline({
      endReason: 'all_answered',
      players: [{ name: 'Anna', eliminated: false }, { name: 'Mikko', eliminated: false }]
    }),
    'Kaikki vastaukset sanottu!'
  );
});

// ---------- SWEAR JAR (HIDDEN RESULTS SUMMARY) ----------

test('swearCountLabel uses the Finnish singular only at exactly one', () => {
  assert.equal(swearCountLabel(0), '0 kirosanaa');
  assert.equal(swearCountLabel(1), '1 kirosana');
  assert.equal(swearCountLabel(2), '2 kirosanaa');
  assert.equal(swearCountLabel(10), '10 kirosanaa');
});

test('fineForAnswer returns zero for clean answers, timeouts, and empty input', () => {
  assert.equal(fineForAnswer('helsinki'), 0);
  assert.equal(fineForAnswer('porvoossa'), 0);
  assert.equal(fineForAnswer(null), 0);
  assert.equal(fineForAnswer(undefined), 0);
  assert.equal(fineForAnswer(''), 0);
  assert.equal(fineForAnswer('   '), 0);
});

test('fineForAnswer prices each tier and explicit inflected forms', () => {
  assert.equal(SWEAR_PRICES.hitto, 1);
  assert.equal(SWEAR_PRICES.perkele, 5);
  assert.equal(SWEAR_PRICES.vittu, 10);

  for(const w of ['hitto', 'hemmetti', 'pahus', 'himputti', 'hitsi', 'hiton']){
    assert.equal(fineForAnswer(w), 1, `expected 1 mk for "${w}"`);
  }
  for(const w of ['perkele', 'saatana', 'helvetti', 'paska', 'jumalauta', 'perkeleen', 'saatanan', 'helvetin', 'paskan']){
    assert.equal(fineForAnswer(w), 5, `expected 5 mk for "${w}"`);
  }
  for(const w of ['vittu', 'vitun', 'vittuun', 'vittujen']){
    assert.equal(fineForAnswer(w), 10, `expected 10 mk for "${w}"`);
  }
});

test('fineForAnswer sums multiple swears and handles case, punctuation, and NFD forms', () => {
  assert.equal(fineForAnswer('vittu perkele hitto'), 16);
  assert.equal(fineForAnswer('helvetin saatana'), 10);
  assert.equal(fineForAnswer('VITTU!'), 10);
  assert.equal(fineForAnswer('Perkele, saatana...'), 10);
  assert.equal(fineForAnswer('Hitto?'), 1);
  assert.equal(fineForAnswer('Vitun, perkeleen!'), 15);
  assert.equal(fineForAnswer('perkeleitä'.normalize('NFD')), 5);
  assert.equal(fineForAnswer('paskaa'), 5);
});

test('fineForAnswer uses whole-word matching so safe words are never fined', () => {
  for(const w of ['vitamiini', 'paskahousu', 'hittonen', 'satama', 'helvetillinen']){
    assert.equal(fineForAnswer(w), 0, `expected 0 mk for "${w}"`);
  }
});

test('fineForAnswer charges flat 5 mk for single-letter asterisk-masked words only', () => {
  assert.equal(fineForAnswer('p******'), 5);
  assert.equal(fineForAnswer('V****!'), 5);
  assert.equal(fineForAnswer('helsinki s***'), 5);
  assert.equal(fineForAnswer('p*** s***'), 10);
  assert.equal(fineForAnswer('***'), 0);
  assert.equal(fineForAnswer('ab***'), 0);
  assert.equal(fineForAnswer('123***'), 0);
});

test('deriveSwearJar returns an empty summary for clean histories', () => {
  const jar = deriveSwearJar(['Anna', 'Mikko'], [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki' },
    { round: 1, playerIndex: 1, outcome: 'invalid', raw: 'vitamiini', canonical: null },
    { round: 2, playerIndex: 0, outcome: 'timeout', raw: null, canonical: null }
  ]);
  assert.deepEqual(jar, {
    total: 0,
    swearCount: 0,
    coins: 0,
    players: [],
    topDonors: [],
    mostExpensive: null
  });
  assert.equal(formatTopDonorsLine(jar.topDonors), '');
  assert.equal(formatMostExpensiveLine(jar.mostExpensive), '');
});

test('deriveSwearJar scales coins at one per 5 mk started, capped at 12', () => {
  const coinsFor = (raw) => deriveSwearJar(['Anna', 'Mikko'], [
    { round: 1, playerIndex: 0, outcome: 'invalid', raw, canonical: null }
  ]).coins;

  assert.equal(coinsFor('hitto'), 1); // 1 mk -> 1 coin
  assert.equal(coinsFor('perkele'), 1); // 5 mk -> 1 coin
  assert.equal(coinsFor('perkele hitto'), 2); // 6 mk -> 2 coins
  assert.equal(coinsFor('vittu vittu vittu vittu vittu vittu'), 12); // 60 mk -> 12 coins
  assert.equal(coinsFor('vittu vittu vittu vittu vittu vittu vittu perkele'), 12); // 75 mk -> capped at 12
});

test('deriveSwearJar computes totals, ordering, top donors, ties, and most expensive answer', () => {
  const names = ['Anna', 'Mikko', 'Liisa'];
  const history = [
    { round: 1, playerIndex: 0, outcome: 'invalid', raw: 'perkele saatana', canonical: null }, // Anna: 10 mk, 2 words
    { round: 1, playerIndex: 1, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki' }, // Mikko: 0 mk
    { round: 1, playerIndex: 2, outcome: 'invalid', raw: 'Vittu!', canonical: null }, // Liisa: 10 mk, 1 word (earlier 10 mk tie)
    { round: 2, playerIndex: 0, outcome: 'invalid', raw: 'hitto', canonical: null }, // Anna: +1 mk -> 11 mk
    { round: 2, playerIndex: 1, outcome: 'timeout', raw: null, canonical: null }, // Mikko: 0 mk
    { round: 2, playerIndex: 2, outcome: 'invalid', raw: 'hemmetti', canonical: null } // Liisa: +1 mk -> 11 mk
  ];
  const jar = deriveSwearJar(names, history);

  assert.equal(jar.total, 22);
  assert.equal(jar.swearCount, 5);
  assert.equal(jar.coins, 5);
  // Only payers, ordered highest first then player order.
  assert.deepEqual(jar.players.map(p => [p.name, p.total]), [['Anna', 11], ['Liisa', 11]]);
  // Tie joins names in player order.
  assert.equal(formatTopDonorsLine(jar.topDonors), 'Suurimmat lahjoittajat: Anna, Liisa (11 mk)');
  // Tie for most expensive answer picks the earliest turn.
  assert.equal(formatMostExpensiveLine(jar.mostExpensive), 'Kallein vastaus: "perkele saatana" (Anna, 10 mk)');

  // Single top donor wording when one player leads.
  const single = deriveSwearJar(names, [
    ...history,
    { round: 3, playerIndex: 2, outcome: 'invalid', raw: 'paska', canonical: null } // Liisa -> 16 mk
  ]);
  assert.deepEqual(single.players.map(p => [p.name, p.total]), [['Liisa', 16], ['Anna', 11]]);
  assert.equal(formatTopDonorsLine(single.topDonors), 'Suurin lahjoittaja: Liisa (16 mk)');
});

test('deriveSwearJar drops totals after undoLastEntry removes a fined turn', () => {
  const names = ['Anna', 'Mikko'];
  const history = [
    { round: 1, playerIndex: 0, outcome: 'ok', raw: 'helsinki', canonical: 'helsinki' },
    { round: 1, playerIndex: 1, outcome: 'invalid', raw: 'vittu', canonical: null }
  ];
  assert.equal(deriveSwearJar(names, history).total, 10);

  const undone = undoLastEntry(history);
  const after = deriveSwearJar(names, undone);
  assert.equal(after.total, 0);
  assert.equal(after.swearCount, 0);
  assert.equal(after.coins, 0);
  assert.deepEqual(after.players, []);
  assert.equal(after.mostExpensive, null);
});
