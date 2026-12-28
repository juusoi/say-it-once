// Unit tests for the pure warning/card rules. No dependencies, no framework:
//   node --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');

const {
  cardForWarnings,
  warningCountLabel,
  warningMessage,
  answerCountLabel,
  eliminationReasonMessage,
  rankPlayers
} = require('../js/rules.js');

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
  assert.equal(warningMessage('Väärä vastaus!', 1), 'Väärä vastaus! 🟨 Keltainen kortti.');
});

test('warningMessage appends the red card phrase, and elimination, at two', () => {
  assert.equal(warningMessage('Väärä vastaus!', 2), 'Väärä vastaus! 🟥 Punainen kortti — pois pelistä.');
});

test('warningMessage keeps the caller-supplied reason prefix intact', () => {
  assert.equal(warningMessage('Aika loppui!', 1), 'Aika loppui! 🟨 Keltainen kortti.');
  assert.equal(warningMessage('Helsinki on jo sanottu!', 2), 'Helsinki on jo sanottu! 🟥 Punainen kortti — pois pelistä.');
});

test('answerCountLabel uses the Finnish singular only at exactly one', () => {
  assert.equal(answerCountLabel(0), '0 vastausta');
  assert.equal(answerCountLabel(1), '1 vastaus');
  assert.equal(answerCountLabel(2), '2 vastausta');
  assert.equal(answerCountLabel(10), '10 vastausta');
});

test('eliminationReasonMessage pairs the player name with the red card reason', () => {
  assert.equal(
    eliminationReasonMessage('Mikko', 'Aika loppui!', 2),
    'Mikko: Aika loppui! 🟥 Punainen kortti — pois pelistä.'
  );
  assert.equal(
    eliminationReasonMessage('Anna', 'Helsinki on jo sanottu!', 2),
    'Anna: Helsinki on jo sanottu! 🟥 Punainen kortti — pois pelistä.'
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
