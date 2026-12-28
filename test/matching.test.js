// Unit tests for the pure matching logic. No dependencies, no framework:
//   node --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');

const { normalize, hasLetters, levenshtein, stemOf, matchAnswer, pickBestAlternative, validateCategories } = require('../js/matching.js');
const { defaultCategories } = require('../js/categories.js');

const CITIES = defaultCategories()[0].answers;
const match = (raw) => matchAnswer(raw, CITIES);

test('normalize folds case, trims and strips punctuation', () => {
  assert.equal(normalize('Helsinki'), 'helsinki');
  assert.equal(normalize('  HELSINKI  '), 'helsinki');
  assert.equal(normalize('Helsinki!'), 'helsinki');
  assert.equal(normalize('Jyväskylä'), 'jyväskylä', 'ä/ö/å must survive');
  assert.equal(normalize('Ma"tti'), 'matti');
  assert.equal(normalize('123'), '');
  assert.equal(normalize('   '), '');
});

test('normalize keeps single spaces and hyphens, which compound answers need', () => {
  assert.equal(normalize('Iso-Britannia'), 'iso-britannia');
  assert.equal(normalize('  Uusi  Seelanti '), 'uusi seelanti');
  assert.equal(normalize('uusi\t\nseelanti'), 'uusi seelanti');
});

test('hasLetters requires at least one letter surviving normalize', () => {
  for(const bad of ['-', '123-456', ' - ', '', '   ', '!!!', '123']){
    assert.equal(hasLetters(bad), false, `expected false for ${JSON.stringify(bad)}`);
  }
  for(const ok of ['a', 'Helsinki', 'Åbo', 'Iso-Britannia', 'ä']){
    assert.equal(hasLetters(ok), true, `expected true for ${JSON.stringify(ok)}`);
  }
});

test('normalize folds decomposed Unicode (NFD) to NFC so Finnish letters survive', () => {
  assert.equal(normalize('Jyväskylä'.normalize('NFD')), 'jyväskylä');
  assert.equal(normalize('Åbo'.normalize('NFD')), 'åbo');
  assert.equal(normalize('Öljy'.normalize('NFD')), 'öljy');
  assert.equal(match('Jyväskylässä'.normalize('NFD')), 'jyväskylä');
});

test('levenshtein counts single edits of each kind', () => {
  assert.equal(levenshtein('pori', 'pori'), 0);
  assert.equal(levenshtein('poro', 'pori'), 1, 'substitution');
  assert.equal(levenshtein('por', 'pori'), 1, 'deletion');
  assert.equal(levenshtein('porii', 'pori'), 1, 'insertion');
  assert.equal(levenshtein('', 'pori'), 4);
  assert.equal(levenshtein('helsinki', 'turku'), 7);
});

test('an exact canonical matches', () => {
  assert.equal(match('helsinki'), 'helsinki');
  assert.equal(match('porvoo'), 'porvoo');
  assert.equal(match('Helsinki'), 'helsinki');
  assert.equal(match('  HELSINKI  '), 'helsinki');
});

test('a listed inflected form matches its canonical', () => {
  assert.equal(match('helsingissä'), 'helsinki');
  assert.equal(match('tampereella'), 'tampere');
  assert.equal(match('lahdessa'), 'lahti');
  assert.equal(match('turussa'), 'turku');
});

test('nonsense and empty input are rejected', () => {
  assert.equal(match('qwertyuiop'), null);
  assert.equal(match(''), null);
  assert.equal(match('   '), null);
  assert.equal(match('!!!'), null);
});

// ---------------------------------------------------------------------------
// Baseline: the two behaviours the next two commits deliberately change.
// These assertions are expected to flip, and the diff that flips them is the
// record of what was traded. See ROADMAP.md items 3 and 4.
// ---------------------------------------------------------------------------

test('cities without listed forms still accept their inflections', () => {
  // Was the most unfair failure in the game: 52 of 72 cities used to accept
  // the base form only, so a correct answer earned a yellow card. ROADMAP #3.
  assert.equal(match('porvoossa'), 'porvoo');
  assert.equal(match('kuusamossa'), 'kuusamo');
  assert.equal(match('haminassa'), 'hamina');
  assert.equal(match('mäntässä'), 'mänttä');
});

test('stemOf absorbs consonant gradation, i -> e stems and -nen words', () => {
  assert.equal(stemOf('helsinki'), 'helsin');   // k -> g
  assert.equal(stemOf('lahti'), 'lah');         // t -> d
  assert.equal(stemOf('riihimäki'), 'riihimä'); // ki -> e
  assert.equal(stemOf('parainen'), 'parais');   // nen -> s
  assert.equal(stemOf('kemi'), 'kem');          // floor of three characters
  assert.equal(stemOf('oma'), 'oma');           // never shorter than the word
});

// The load-bearing test. Every one of the 72 cities, in the form a Finnish
// speaker actually says for "in <city>" -- inessive -ssa/-ssä, or adessive
// -lla/-llä where that is the idiomatic one. Without this sweep the stem rule
// is a guess.
const INESSIVE = {
  helsinki:'helsingissä', espoo:'espoossa', tampere:'tampereella', vantaa:'vantaalla',
  oulu:'oulussa', turku:'turussa', jyväskylä:'jyväskylässä', lahti:'lahdessa',
  kuopio:'kuopiossa', kouvola:'kouvolassa', pori:'porissa', joensuu:'joensuussa',
  lappeenranta:'lappeenrannassa', hämeenlinna:'hämeenlinnassa', vaasa:'vaasassa',
  seinäjoki:'seinäjoella', rovaniemi:'rovaniemellä', mikkeli:'mikkelissä',
  kotka:'kotkassa', salo:'salossa', porvoo:'porvoossa', kokkola:'kokkolassa',
  hyvinkää:'hyvinkäällä', lohja:'lohjalla', järvenpää:'järvenpäässä', rauma:'raumalla',
  kajaani:'kajaanissa', imatra:'imatralla', riihimäki:'riihimäellä', nokia:'nokialla',
  kerava:'keravalla', savonlinna:'savonlinnassa', varkaus:'varkaudessa', raahe:'raahessa',
  kaskinen:'kaskisissa', kristiinankaupunki:'kristiinankaupungissa', ylivieska:'ylivieskassa',
  iisalmi:'iisalmessa', valkeakoski:'valkeakoskella', kauhava:'kauhavalla',
  kauhajoki:'kauhajoella', loviisa:'loviisassa', naantali:'naantalissa',
  uusikaupunki:'uudessakaupungissa', heinola:'heinolassa', pieksämäki:'pieksämäellä',
  forssa:'forssassa', äänekoski:'äänekoskella', kuusamo:'kuusamossa', tornio:'torniossa',
  kemi:'kemissä', kemijärvi:'kemijärvellä', loimaa:'loimaalla', somero:'somerolla',
  parainen:'paraisissa', hamina:'haminassa', orimattila:'orimattilassa',
  pietarsaari:'pietarsaaressa', uusikaarlepyy:'uudessakaarlepyyssä', ikaalinen:'ikaalisissa',
  virrat:'virroilla', parkano:'parkanossa', sastamala:'sastamalassa', akaa:'akaassa',
  kangasala:'kangasalla', raisio:'raisiossa', kaarina:'kaarinassa',
  kirkkonummi:'kirkkonummella', tuusula:'tuusulassa', nurmijärvi:'nurmijärvellä',
  vihti:'vihdissä', mänttä:'mäntässä'
};

test('the inessive corpus covers every city in the list', () => {
  const listed = CITIES.map(a => a.canonical).sort();
  assert.deepEqual(Object.keys(INESSIVE).sort(), listed,
    'a city was added or renamed without updating the corpus below');
});

test('every city accepts the form a Finnish speaker actually says', () => {
  const failures = [];
  for(const [canonical, inessive] of Object.entries(INESSIVE)){
    const got = match(inessive);
    if(got !== canonical) failures.push(`${inessive} -> ${got} (expected ${canonical})`);
  }
  assert.deepEqual(failures, [], `${failures.length} of 72 cities reject a correct answer`);
});

test('the longest matching stem wins, so the shorter city cannot steal it', () => {
  assert.equal(match('kemissä'), 'kemi');
  assert.equal(match('kemijärvellä'), 'kemijärvi'); // not kemi, via stem "kem"
  assert.equal(match('porissa'), 'pori');
  assert.equal(match('porvoossa'), 'porvoo');       // not pori, via stem "por"
  assert.equal(match('kauhavalla'), 'kauhava');
  assert.equal(match('kauhajoella'), 'kauhajoki');  // not kauhava, via stem "kauha"
});

test('a stem without a case ending after it is not a match', () => {
  // Three-character stems are the loosest, so these are the cases that would
  // hurt: "sal" prefixes salaatti, "vaa" prefixes vaahtera, "kot" kotletti.
  assert.equal(match('salaatti'), null);
  assert.equal(match('vaahtera'), null);
  assert.equal(match('kotletti'), null);
  assert.equal(match('porvoolainen'), null, 'ROADMAP #3 expected to have to accept this');
  assert.equal(match('helsin'), null, 'a bare stem is not an answer');
});

test('genitive and illative forms are accepted too', () => {
  assert.equal(match('helsingin'), 'helsinki');
  assert.equal(match('poriin'), 'pori');
  assert.equal(match('kuusamoon'), 'kuusamo');
  assert.equal(match('porvoosta'), 'porvoo');
  assert.equal(match('kuusamolle'), 'kuusamo');
});

test('the fuzzy fallback no longer accepts near-miss nonsense', () => {
  // One edit used to be allowed even on four-letter canonicals. ROADMAP #4.
  assert.equal(match('poro'), null, 'rejected by the six-character floor');
  assert.equal(match('talo'), null, 'rejected by the first-letter guard');
  assert.equal(match('sali'), null);
  assert.equal(match('koira'), null);
});

test('the fuzzy fallback still absorbs one edit on longer names', () => {
  // The point of the fallback: speech-to-text noise on a name long enough
  // that one wrong character is clearly noise rather than a different word.
  assert.equal(match('kuopiu'), 'kuopio');
  assert.equal(match('savonlinnna'), 'savonlinna');
  assert.equal(match('lappeenrantta'), 'lappeenranta');
});

test('a wrong first letter is never a fuzzy match', () => {
  assert.equal(match('kuopiu'), 'kuopio');
  assert.equal(match('tuopio'), null, 'same distance, wrong initial sound');
});

test('pins current loose stem matching on short city names (FINDINGS.md H)', () => {
  // Bare "poro" is rejected by the fuzzy threshold floor, while three-character
  // stems ("por" for pori, "kot" for kotka) still accept inflected forms here.
  assert.equal(match('poro'), null);
  assert.equal(match('poron'), 'pori');
  assert.equal(match('porolla'), 'pori');
  assert.equal(match('kotiin'), 'kotka');
});

test('pickBestAlternative selects the highest-ranked valid match or falls back to top guess', () => {
  assert.equal(
    pickBestAlternative([{ transcript: 'porvoo x' }, { transcript: 'porvoossa' }], CITIES),
    'porvoossa'
  );
  assert.equal(
    pickBestAlternative([{ transcript: 'turku' }, { transcript: 'helsinki' }], CITIES),
    'turku'
  );
  assert.equal(
    pickBestAlternative([{ transcript: 'foo' }, { transcript: 'bar' }], CITIES),
    'foo'
  );
  assert.equal(pickBestAlternative(['invalid', 'lahdessa'], CITIES), 'lahdessa');
  assert.equal(pickBestAlternative([], CITIES), '');
});

// ---------------------------------------------------------------------------
// validateCategories: category data arrives as hand-written JSON, so every
// mistake that would otherwise surface as an unfair card must be named here.
// ---------------------------------------------------------------------------

const category = (answers, name = 'Testi') => [{ name, answers }];

test('validateCategories accepts the shipped data and answers without forms', () => {
  assert.equal(validateCategories(defaultCategories()), null);
  assert.equal(validateCategories(category([{ canonical: 'iso-britannia' }, { canonical: 'uusi seelanti', forms: [] }])), null);
});

test('validateCategories rejects anything that is not a list of categories', () => {
  for(const bad of [null, {}, 'x', [], [null], [{}], [{ name: 'Testi' }], [{ name: ' ', answers: [{ canonical: 'a' }] }]]){
    assert.equal(typeof validateCategories(bad), 'string', JSON.stringify(bad));
  }
});

test('validateCategories rejects a category with no answers', () => {
  assert.match(validateCategories(category([])), /Testi/);
});

test('validateCategories rejects malformed answers and forms', () => {
  for(const bad of [null, 'turku', {}, { canonical: 1 }, { canonical: 'turku', forms: 'turussa' }, { canonical: 'turku', forms: [1] }]){
    assert.equal(typeof validateCategories(category([bad])), 'string', JSON.stringify(bad));
  }
});

test('validateCategories rejects words that matchAnswer could never match', () => {
  // Input is normalized before comparison but the data is not, so an uppercase
  // letter or a digit here would card every player who gives the right answer.
  assert.match(validateCategories(category([{ canonical: 'Turku' }])), /"Turku".*"turku"/);
  assert.equal(typeof validateCategories(category([{ canonical: '7' }])), 'string');
  assert.equal(typeof validateCategories(category([{ canonical: '-' }])), 'string');
  assert.match(validateCategories(category([{ canonical: 'uusi  seelanti' }])), /muodossa "uusi seelanti"/);
  assert.match(validateCategories(category([{ canonical: 'turku', forms: ['Turussa'] }])), /"Turussa"/);
});

test('validateCategories never suggests a mangled word', () => {
  // normalize() drops é and digits, so its output is only a good suggestion
  // when case and spacing were the whole problem.
  for(const word of ['café', 'formula 1']){
    const msg = validateCategories(category([{ canonical: word }]));
    assert.ok(msg.includes(`"${word}"`), msg);
    assert.doesNotMatch(msg, /muodossa/);
  }
});

test('validateCategories rejects a word claimed by two answers', () => {
  assert.match(validateCategories(category([{ canonical: 'turku' }, { canonical: 'turku' }])), /"turku"/);
  assert.match(validateCategories(category([{ canonical: 'turku', forms: ['pori'] }, { canonical: 'pori' }])), /"pori"/);
  assert.match(validateCategories(category([{ canonical: 'turku', forms: ['x'] }, { canonical: 'pori', forms: ['x'] }])), /"x"/);
  assert.equal(validateCategories(category([{ canonical: 'turku', forms: ['turku'] }])), null, 'repeating its own word is harmless');
});
