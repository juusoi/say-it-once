// ---------- STATE ----------
const TRANSITION_SECONDS = 5;
const TURN_SECONDS = 20;
const URGENT_SECONDS = 5; // the turn timer changes colour for the last few seconds
const MIC_IDLE_HINT = (window.SpeechRecognition || window.webkitSpeechRecognition)
  ? "Paina nappia tai pidä välilyöntiä pohjassa puhuessasi"
  : "Kirjoita vastaus ja paina Enter";
let CATEGORIES = defaultCategories();
let selectedCategoryIndex = 0;
let playerNames = [];
let history = [];
let gameState = null;
let phase = 'idle'; // 'idle' | 'transition' | 'turn' | 'paused'
let pausedFromPhase = null; // 'transition' | 'turn' | 'winner'
let remainingMs = 0;
let phaseDeadline = 0;
let phaseTimer = null;
let rewindsInPause = 0;
let historyModifiedInPause = false;
let pendingOverrideText = null;
let lastSyncedPauseEntry = null;
let recognizer = null;
// stop() is asynchronous: the recognizer lives on until onend. A press in that
// gap is remembered here ('space' | 'button') and honoured once it has ended.
let micStopping = false;
let queuedListen = null;
let spaceHolding = false;
let spacePhysicallyDown = false;
let lastAnswerWasTyped = false;
let micOffTonePlayed = false;
let micScored = false;
// Bumped every time a turn or transition begins/ends. A speech result captured
// for an older turn carries that turn's id and is ignored, so a late result
// cannot be counted twice -- once by the timeout and once by the answer it
// eventually returns.
let turnId = 0;
let audioCtx = null;

// ---------- SETUP SCREEN ----------
function renderCategorySelect(){
  const sel = document.getElementById('category-select');
  sel.innerHTML = '';
  CATEGORIES.forEach((cat, idx) => {
    const opt = document.createElement('option');
    opt.value = idx;
    opt.textContent = `${cat.name} (${cat.answers.length} vastausta)`;
    sel.appendChild(opt);
  });
  sel.value = selectedCategoryIndex;
}

function addPlayerInput(name=""){
  const row = document.createElement('div');
  row.className = 'player-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Pelaajan nimi';
  input.value = name;

  const remove = document.createElement('button');
  remove.className = 'remove-btn';
  remove.textContent = '✕';
  remove.setAttribute('aria-label', 'Poista pelaaja');
  remove.addEventListener('click', () => row.remove());

  row.append(input, remove);
  document.getElementById('player-inputs').appendChild(row);
}
addPlayerInput(); addPlayerInput();
renderCategorySelect();

document.getElementById('manual-input').addEventListener('keydown', (e) => {
  if(e.key === 'Enter') submitManual();
});

document.getElementById('pause-answer-input').addEventListener('keydown', (e) => {
  if(e.key === 'Enter') markLastEntryOk();
});

// Clear any pending moderator override as soon as the input text changes so
// "Hyväksy silti" can never submit stale text from an earlier attempt.
document.getElementById('pause-answer-input').addEventListener('input', () => {
  if(pendingOverrideText !== null){
    pendingOverrideText = null;
    document.getElementById('btn-override-ok').classList.add('hidden');
    const msgEl = document.getElementById('pause-entry-message');
    msgEl.textContent = '';
    msgEl.classList.add('hidden');
  }
});

// The version is a single constant in js/version.js, shown in the footer so it
// is visible on every screen. Kept out of game logic entirely.
document.getElementById('version-line').textContent = `Versio ${APP_VERSION}`;

// Run on load as well as at game start: the setup screen is the one place where
// "your browser has no speech recognition" is useful before anyone commits to a game.
checkSpeechSupport();

// The admin editor is reachable only at #admin. Nothing is hidden for security
// -- it is client-side and persists nothing -- but a raw JSON textarea is not
// something to hand a player who came to play a party game.
function syncAdminVisibility(){
  const entry = document.getElementById('admin-entry');
  entry.classList.toggle('hidden', location.hash !== '#admin');
}
syncAdminVisibility();
window.addEventListener('hashchange', syncAdminVisibility);

// The one place that switches screens. data-screen lets the stylesheet use the
// full laptop width for the game without a class per screen.
function showScreen(id){
  for(const screen of ['setup-screen', 'admin-screen', 'game-screen', 'winner-screen']){
    document.getElementById(screen).classList.toggle('hidden', screen !== id);
  }
  // The title and rules are for the setup screen; in a game they only push the
  // timer and the scoreboard down.
  document.getElementById('intro').classList.toggle('hidden', id !== 'setup-screen');
  document.body.dataset.screen = id;
}

function syncDerivedState(){
  gameState = deriveGameState(playerNames, history, currentAnswers().length);
  const indicator = document.getElementById('round-indicator');
  indicator.textContent = gameState.suddenDeath
    ? `Kierros ${gameState.round} · Jatkokierros`
    : `Kierros ${gameState.round}`;
  renderScoreboard();
}

function showGameStage(stageName){
  document.getElementById('transition-stage').classList.toggle('hidden', stageName !== 'transition');
  document.getElementById('turn-stage').classList.toggle('hidden', stageName !== 'turn');
  document.getElementById('pause-panel').classList.toggle('hidden', stageName !== 'paused');
  document.getElementById('pause-btn').classList.toggle('hidden', stageName === 'paused');
}

function startGame(){
  selectedCategoryIndex = parseInt(document.getElementById('category-select').value, 10);
  const inputs = [...document.querySelectorAll('#player-inputs input')];
  playerNames = inputs.map(i => i.value.trim()).filter(Boolean);
  const errEl = document.getElementById('setup-error');
  if(playerNames.length < 2){
    errEl.textContent = 'Kirjoita vähintään kahden pelaajan nimet.';
    return;
  }
  errEl.textContent = '';
  history = [];
  pausedFromPhase = null;
  remainingMs = 0;
  rewindsInPause = 0;
  historyModifiedInPause = false;
  pendingOverrideText = null;
  lastSyncedPauseEntry = null;
  spacePhysicallyDown = false;
  lastAnswerWasTyped = false;
  syncDerivedState();
  showScreen('game-screen');
  document.getElementById('manual-input').value = '';
  document.getElementById('category-name').textContent = CATEGORIES[selectedCategoryIndex].name;
  clearLastTurn();
  startTransition();
  checkSpeechSupport();
}

// Leaving mid-game throws the turn history away, so ask first. Player names
// stay filled in on the setup screen.
function quitGame(){
  if(phase !== 'paused' || !gameState || gameState.gameOver) return;
  if(confirm('Lopetetaanko peli? Tätä peliä ei voi enää jatkaa.')) resetGame();
}

function resetGame(){
  clearTimer();
  stopListening();
  phase = 'idle';
  pausedFromPhase = null;
  remainingMs = 0;
  history = [];
  playerNames = [];
  gameState = null;
  pendingOverrideText = null;
  lastSyncedPauseEntry = null;
  spacePhysicallyDown = false;
  lastAnswerWasTyped = false;
  document.getElementById('manual-input').value = '';
  clearLastTurn();
  showScreen('setup-screen');
  renderCategorySelect();
}

// ---------- ADMIN ----------
function openAdmin(){
  document.getElementById('admin-json').value = JSON.stringify(CATEGORIES, null, 2);
  document.getElementById('admin-error').textContent = '';
  showScreen('admin-screen');
}
function closeAdmin(){
  showScreen('setup-screen');
}
function saveAdmin(){
  const errEl = document.getElementById('admin-error');
  let parsed;
  try{
    parsed = JSON.parse(document.getElementById('admin-json').value);
  } catch(e){
    errEl.textContent = 'JSON on virheellinen: ' + e.message;
    return;
  }
  const problem = validateCategories(parsed);
  if(problem){
    errEl.textContent = problem;
    return;
  }
  CATEGORIES = parsed;
  selectedCategoryIndex = 0;
  errEl.textContent = '';
  closeAdmin();
  renderCategorySelect();
}

// ---------- SPEECH ----------
function checkSpeechSupport(){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const warn = document.getElementById('unsupported-warning');
  if(!SR){
    warn.classList.remove('hidden');
    document.getElementById('mic-btn').disabled = true;
    document.getElementById('mic-btn').style.opacity = 0.4;
  } else {
    warn.classList.add('hidden');
  }
}

const SPEECH_ERRORS = {
  'not-allowed': "Mikrofonin käyttö on estetty — salli se selaimen asetuksista.",
  'service-not-allowed': "Selain ei salli puheentunnistusta tällä sivulla.",
  'audio-capture': "Mikrofonia ei löytynyt.",
  'network': "Puheentunnistus vaatii verkkoyhteyden.",
  'no-speech': "En kuullut mitään — yritä uudelleen tai kirjoita."
};

function setMicUI(listening, hintText){
  const btn = document.getElementById('mic-btn');
  btn.classList.toggle('listening', listening);
  btn.setAttribute('aria-pressed', listening ? 'true' : 'false');
  btn.setAttribute('aria-label', listening ? 'Lopeta kuuntelu' : 'Käynnistä mikrofoni');
  document.getElementById('mic-state').textContent = listening ? 'Mikrofoni päällä' : 'Mikrofoni pois';
  if(hintText !== undefined){
    document.getElementById('mic-hint').textContent = hintText;
  }
}

function toggleListening(){
  if(queuedListen){
    queuedListen = null;
    setMicUI(false, MIC_IDLE_HINT);
  } else if(recognizer && !micStopping){
    finishListening();
  } else {
    startListening(false);
  }
}

function startListening(viaSpace){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(!SR || phase !== 'turn' || !gameState || gameState.gameOver) return;
  lastAnswerWasTyped = false;
  // The mic press is a user gesture, so it is where the AudioContext is
  // allowed to be created or resumed. Browsers block autoplay otherwise.
  ensureAudio();
  // Already listening: constructing a second recognizer over the live one and
  // calling start() again throws InvalidStateError.
  if(recognizer){
    if(micStopping){
      queuedListen = viaSpace ? 'space' : 'button';
      setMicUI(false, "Hetki, mikrofoni avautuu uudelleen…");
    }
    return;
  }
  micStopping = false;
  const hint = document.getElementById('mic-hint');
  const startedTurn = turnId;
  recognizer = new SR();
  recognizer.lang = 'fi-FI';
  recognizer.interimResults = false;
  recognizer.maxAlternatives = 3;

  micOffTonePlayed = false;
  micScored = false;
  setMicUI(true, viaSpace
    ? "Kuuntelen — vapauta välilyönti kun olet valmis"
    : "Kuuntelen — puhu nyt");

  recognizer.onresult = (event) => {
    // A result that arrives after the turn has moved on (timeout, pause,
    // another answer) belongs to a finished turn and must not be scored.
    if(startedTurn !== turnId || phase !== 'turn') return;
    micScored = true;
    handleAnswer(pickBestAlternative(event.results[0]));
  };
  // onerror is always followed by onend, which would reset the hint and hide the
  // reason. Keep whatever the error handler wrote.
  let errored = false;
  recognizer.onerror = (event) => {
    errored = true;
    if(startedTurn !== turnId) return;
    hint.textContent = SPEECH_ERRORS[event.error]
      || "En saanut selvää — yritä uudelleen tai kirjoita.";
  };
  recognizer.onend = () => {
    const queued = queuedListen;
    recognizer = null;
    micStopping = false;
    queuedListen = null;
    spaceHolding = false;
    setMicUI(false, errored ? undefined : MIC_IDLE_HINT);
    // Skip the mic-off cue when an answer tone (ok/warn/red) already played,
    // or when finishListening() already played it on release/toggle.
    if(!micScored && !micOffTonePlayed && phase === 'turn'){
      micOffTonePlayed = true;
      playTone('mic-off');
    }
    if(queued && startedTurn === turnId && phase === 'turn'){
      spaceHolding = queued === 'space';
      startListening(spaceHolding);
    }
  };

  try{
    recognizer.start();
    playTone('mic-on');
  } catch(e){
    recognizer = null;
    spaceHolding = false;
    setMicUI(false, "Puheentunnistus ei käynnistynyt — kirjoita vastaus.");
  }
}

// End listening gracefully (spacebar release or tapping the active mic button):
// call stop() rather than abort() so speech already captured is still finalized
// and delivered to onresult.
function finishListening(){
  if(!recognizer) return;
  if(micStopping){
    // Released again before the mic had reopened.
    queuedListen = null;
    setMicUI(false, MIC_IDLE_HINT);
    return;
  }
  micStopping = true;
  if(!micOffTonePlayed){
    micOffTonePlayed = true;
    playTone('mic-off');
  }
  setMicUI(false, "Hetki, tunnistan puhetta…");
  try{ recognizer.stop(); } catch(e){ /* already stopped */ }
}

// Stop an in-flight recognizer without scoring its result. The turn-id guard
// in onresult already rejects late results; this also releases the mic and
// resets the button so it does not stay stuck pulsing.
function stopListening(){
  spaceHolding = false;
  micStopping = false;
  queuedListen = null;
  if(!recognizer) return;
  const r = recognizer;
  recognizer = null;
  r.onresult = null;
  r.onend = null;
  r.onerror = null;
  try{ r.abort(); } catch(e){ /* already stopped */ }
  setMicUI(false, MIC_IDLE_HINT);
}

function isTypingTarget(el){
  if(!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function isActivePlayPhase(){
  return (phase === 'transition' || phase === 'turn')
    && gameState !== null
    && !gameState.gameOver
    && !document.getElementById('game-screen').classList.contains('hidden');
}

// Push-to-talk with spacebar hold opens the mic only during an active turn
// (never during transition or pause). Holding Space slightly before the
// transition finishes is tracked via `spacePhysicallyDown` so the mic opens as
// soon as the turn begins, while ignoring key repeats. Ignored when typing in
// an input so multi-word manual answers still accept spaces.
document.addEventListener('keydown', (e) => {
  if(e.code !== 'Space') return;
  if(!isActivePlayPhase() || isTypingTarget(e.target)) return;
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(!SR) return;
  // Prevent page scrolling and prevent Space from triggering a synthetic click
  // if the mic button happens to have focus.
  e.preventDefault();
  if(spacePhysicallyDown) return;
  spacePhysicallyDown = true;
  if(phase === 'turn' && !spaceHolding){
    spaceHolding = true;
    startListening(true);
  }
});

document.addEventListener('keyup', (e) => {
  if(e.code !== 'Space') return;
  spacePhysicallyDown = false;
  if(!spaceHolding) return;
  e.preventDefault();
  spaceHolding = false;
  finishListening();
});

window.addEventListener('blur', () => {
  spacePhysicallyDown = false;
  if(!spaceHolding) return;
  spaceHolding = false;
  finishListening();
});

function submitManual(){
  if(phase !== 'turn') return;
  const input = document.getElementById('manual-input');
  if(!input.value.trim()) return;
  lastAnswerWasTyped = true;
  // A typed answer is submitted by the same click/keypress gesture the mic
  // uses, so unlock audio here too.
  ensureAudio();
  handleAnswer(input.value.trim());
  input.value = "";
}

// ---------- MATCHING ----------
// normalize(), levenshtein() and matchAnswer() live in js/matching.js so that
// Node can import them for unit tests. matchAnswer() takes the answer list as
// an argument rather than reaching for these globals; this is the one place
// that knows which list is live.
function currentAnswers(){
  return CATEGORIES[selectedCategoryIndex].answers;
}

// The recognizer is asked for maxAlternatives guesses, ranked by its own
// confidence. Take the highest-ranked one that is actually a valid answer in this
// category, and otherwise fall back to its top guess so that a rejection quotes
// what the player was actually heard to say.
function pickBestAlternative(result){
  for(let i = 0; i < result.length; i++){
    if(matchAnswer(result[i].transcript, currentAnswers())) return result[i].transcript;
  }
  return result[0].transcript;
}

// ---------- GAME LOGIC ----------
function handleAnswer(raw){
  if(phase !== 'turn' || !gameState || gameState.gameOver) return;
  const answer = matchAnswer(raw, currentAnswers());

  if(!answer){
    recordTurn({
      outcome: 'invalid',
      raw,
      canonical: null,
      reasonPrefix: `"${raw}" ei ole tämän kategorian listalla.`
    });
    return;
  }

  if(gameState.usedAnswers.has(answer)){
    recordTurn({
      outcome: 'duplicate',
      raw,
      canonical: null,
      reasonPrefix: `${capitalize(answer)} on jo sanottu!`
    });
    return;
  }

  recordTurn({
    outcome: 'ok',
    raw,
    canonical: answer,
    reasonPrefix: null
  });
}

// The single path every completed turn takes (accepted, invalid, duplicate or
// timeout). Appending to `history` and re-deriving state via deriveGameState()
// keeps turn progression, full-round completion, sudden death and undo in sync.
function recordTurn(partialEntry){
  clearTimer();
  stopListening();
  turnId += 1;

  const pIdx = gameState.currentIndex;
  const prevWarnings = gameState.players[pIdx].warnings;
  const entry = {
    round: gameState.round,
    playerIndex: pIdx,
    ...partialEntry
  };
  history.push(entry);
  syncDerivedState();

  if(entry.outcome === 'ok'){
    showLastTurn('ok', `${capitalize(entry.canonical)} hyväksytty.`);
  } else {
    const earnedWarnings = prevWarnings + 1;
    const card = cardForWarnings(earnedWarnings);
    const isOut = gameState.players[pIdx].eliminated && !gameState.undecidedEliminations.includes(pIdx);
    showLastTurn(card === 'red' ? 'red' : 'warn', warningMessage(entry.reasonPrefix, earnedWarnings, isOut));
  }

  if(gameState.gameOver){
    finishGame();
    return;
  }
  startTransition();
}

function finishGame(){
  phase = 'idle';
  clearTimer();
  stopListening();
  showScreen('winner-screen');

  const active = gameState.players.filter(p => !p.eliminated);
  const winnerText = document.getElementById('winner-text');
  if(gameState.endReason === 'all_answered'){
    winnerText.textContent = active.length === 1
      ? `🏆 ${active[0].name} voitti! Kaikki vastaukset sanottu.`
      : `🏆 Kaikki vastaukset sanottu!`;
  } else {
    winnerText.textContent = `🏆 ${active[0].name} voitti!`;
  }

  // When the match ends on a red card (e.g. only 2 players left), the game
  // screen hides immediately; surface the exact same elimination reason here.
  const reasonEl = document.getElementById('winner-reason');
  if(gameState.lastEliminationReasons.length > 0){
    reasonEl.textContent = gameState.lastEliminationReasons.join(' ');
    reasonEl.classList.remove('hidden');
  } else {
    reasonEl.textContent = '';
    reasonEl.classList.add('hidden');
  }

  renderResults();
}

function renderResults(){
  const catName = CATEGORIES[selectedCategoryIndex].name;
  document.getElementById('results-heading').textContent = `Tulokset — ${catName}`;
  const list = document.getElementById('results-list');
  list.innerHTML = '';

  const ranked = rankPlayers(gameState.players);
  ranked.forEach((p, idx) => {
    const card = document.createElement('div');
    card.className = 'result-card' + (idx === 0 ? ' first' : '');

    const header = document.createElement('div');
    header.className = 'result-header';

    const rankName = document.createElement('div');
    rankName.className = 'result-rank-name';
    rankName.textContent = `${idx + 1}. ${p.name}`;

    const count = document.createElement('span');
    count.className = 'result-count';
    count.textContent = answerCountLabel(p.answers.length);

    header.append(rankName, count);

    const answersEl = document.createElement('div');
    answersEl.className = 'result-answers';
    answersEl.textContent = p.answers.length > 0
      ? p.answers.map(capitalize).join(', ')
      : 'Ei hyväksyttyjä vastauksia';

    card.append(header, answersEl);
    list.appendChild(card);
  });
}

// ---------- PHASE TIMERS (TRANSITION & TURN) ----------
function startTransition(durationMs){
  stopListening();
  clearTimer();
  turnId += 1;
  document.getElementById('manual-input').value = '';
  if(!gameState || gameState.gameOver) return;

  phase = 'transition';
  showGameStage('transition');

  const banner = document.getElementById('new-round-banner');
  if(gameState.isNewRound){
    banner.textContent = gameState.suddenDeath
      ? 'Kaikki saivat punaisen kortin — jatkokierros alkaa!'
      : `Kierros ${gameState.round} alkaa!`;
    banner.classList.toggle('sudden-death', gameState.suddenDeath);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  document.getElementById('transition-player-name').textContent =
    gameState.players[gameState.currentIndex].name;
  renderScoreboard();

  const ms = durationMs !== undefined ? durationMs : TRANSITION_SECONDS * 1000;
  runPhaseTimer(ms, 'transition-timer', () => startTurn());
}

// Every active turn begins here, and only here: when the 5-second transition
// finishes or when resuming a paused turn.
function startTurn(durationMs){
  stopListening();
  clearTimer();
  if(!gameState || gameState.gameOver) return;

  phase = 'turn';
  turnId += 1;
  showGameStage('turn');
  document.getElementById('announcer').textContent = '';
  // An error hint belongs to the player who got it, not to the next one.
  setMicUI(false, MIC_IDLE_HINT);
  document.getElementById('current-player-name').textContent =
    gameState.players[gameState.currentIndex].name;
  renderScoreboard();

  const ms = durationMs !== undefined ? durationMs : TURN_SECONDS * 1000;
  runPhaseTimer(ms, 'timer', () => handleTimeout());

  // If the turn already expired (e.g. resumed after deadline), do not open the
  // mic or move focus.
  if(phase !== 'turn') return;

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(spacePhysicallyDown && SR && !isTypingTarget(document.activeElement)){
    spaceHolding = true;
    startListening(true);
  } else if(lastAnswerWasTyped || !SR){
    document.getElementById('manual-input').focus();
  }
}

function runPhaseTimer(durationMs, timerElId, onExpire){
  clearTimer();
  remainingMs = Math.max(0, durationMs);
  phaseDeadline = Date.now() + remainingMs;
  let lastShown = -1;
  const timerEl = document.getElementById(timerElId);

  const tick = () => {
    remainingMs = Math.max(0, phaseDeadline - Date.now());
    const seconds = Math.ceil(remainingMs / 1000);
    if(seconds !== lastShown){
      lastShown = seconds;
      timerEl.textContent = `${seconds} s`;
      timerEl.classList.toggle('urgent', phase === 'turn' && seconds <= URGENT_SECONDS);
    }
    if(remainingMs <= 0){
      clearTimer();
      onExpire();
    }
  };

  tick();
  if(remainingMs > 0){
    phaseTimer = setInterval(tick, 100);
  }
}

function clearTimer(){
  if(phaseTimer !== null){
    clearInterval(phaseTimer);
    phaseTimer = null;
  }
}

function handleTimeout(){
  if(phase !== 'turn' || !gameState || gameState.gameOver) return;
  recordTurn({
    outcome: 'timeout',
    raw: null,
    canonical: null,
    reasonPrefix: 'Aika loppui!'
  });
}

// ---------- PAUSE & REWIND ----------
function maxRewinds(){
  return 2 * playerNames.length;
}

function pauseGame(){
  if(phase !== 'transition' && phase !== 'turn') return;
  remainingMs = Math.max(0, phaseDeadline - Date.now());
  clearTimer();
  stopListening();
  spacePhysicallyDown = false;
  turnId += 1;
  pausedFromPhase = phase;
  phase = 'paused';
  rewindsInPause = 0;
  historyModifiedInPause = false;
  pendingOverrideText = null;
  lastSyncedPauseEntry = null;
  document.getElementById('pause-answer-input').value = '';
  showGameStage('paused');
  renderPausePanel();
}

function openPauseFromWinner(){
  if(!gameState) return;
  clearTimer();
  stopListening();
  spacePhysicallyDown = false;
  pausedFromPhase = 'winner';
  phase = 'paused';
  rewindsInPause = 0;
  historyModifiedInPause = false;
  pendingOverrideText = null;
  lastSyncedPauseEntry = null;
  document.getElementById('pause-answer-input').value = '';
  showScreen('game-screen');
  showGameStage('paused');
  renderScoreboard();
  renderPausePanel();
}

function resumeGame(){
  if(phase !== 'paused') return;
  pendingOverrideText = null;
  if(historyModifiedInPause){
    clearLastTurn();
    if(gameState.gameOver){
      finishGame();
    } else {
      startTransition();
    }
    return;
  }

  if(pausedFromPhase === 'winner'){
    finishGame();
  } else if(pausedFromPhase === 'transition'){
    if(remainingMs <= 0) startTurn();
    else startTransition(remainingMs);
  } else if(pausedFromPhase === 'turn'){
    // Even if remainingMs is 0 (e.g. paused after the deadline before the next
    // timer tick), enter 'turn' via startTurn(0) so handleTimeout() runs rather
    // than returning early while phase is still 'paused'.
    startTurn(Math.max(0, remainingMs));
  }
}

function describeEntry(entry){
  const name = playerNames[entry.playerIndex] || '?';
  let detail;
  if(entry.outcome === 'ok'){
    detail = `Hyväksytty (${capitalize(entry.canonical)})`;
  } else if(entry.outcome === 'timeout'){
    detail = 'Aika loppui (varoitus)';
  } else if(entry.outcome === 'duplicate'){
    detail = `Toistettu vastaus: "${entry.raw}" (varoitus)`;
  } else {
    detail = `Hylätty vastaus: "${entry.raw}" (varoitus)`;
  }
  return `Kierros ${entry.round} — ${name}: ${detail}`;
}

function renderPausePanel(messageText){
  const summaryEl = document.getElementById('pause-summary');
  if(gameState.gameOver){
    summaryEl.textContent = 'Peli on päättynyt. Voit vielä korjata tai perua viimeisiä vuoroja.';
  } else {
    const nextName = gameState.players[gameState.currentIndex].name;
    summaryEl.textContent = `Seuraavaksi vuorossa: ${nextName}`;
  }
  document.getElementById('btn-resume').textContent = gameState.gameOver ? 'Näytä tulokset' : 'Jatka peliä';
  document.getElementById('btn-quit').classList.toggle('hidden', gameState.gameOver);

  const last = history.length > 0 ? history[history.length - 1] : null;
  const detailsEl = document.getElementById('pause-entry-details');
  const undoBtn = document.getElementById('btn-undo-turn');
  const markOkBtn = document.getElementById('btn-mark-ok');
  const overrideBtn = document.getElementById('btn-override-ok');
  const markWrongBtn = document.getElementById('btn-mark-wrong');
  const inputRow = document.getElementById('pause-override-input-row');

  if(!last){
    lastSyncedPauseEntry = null;
    detailsEl.textContent = 'Ei vielä pelattuja vuoroja.';
    undoBtn.disabled = true;
    markOkBtn.classList.add('hidden');
    overrideBtn.classList.add('hidden');
    markWrongBtn.classList.add('hidden');
    inputRow.classList.add('hidden');
  } else {
    if(last !== lastSyncedPauseEntry){
      lastSyncedPauseEntry = last;
      document.getElementById('pause-answer-input').value = last.raw ? last.raw : '';
    }
    detailsEl.textContent = describeEntry(last);
    undoBtn.disabled = rewindsInPause >= maxRewinds();
    if(last.outcome === 'ok'){
      markOkBtn.classList.add('hidden');
      overrideBtn.classList.add('hidden');
      markWrongBtn.classList.remove('hidden');
      inputRow.classList.add('hidden');
    } else {
      markOkBtn.classList.remove('hidden');
      markWrongBtn.classList.add('hidden');
      inputRow.classList.remove('hidden');
      overrideBtn.classList.toggle('hidden', pendingOverrideText === null);
    }
  }

  const msgEl = document.getElementById('pause-entry-message');
  if(messageText){
    msgEl.textContent = messageText;
    msgEl.classList.remove('hidden');
  } else {
    msgEl.textContent = '';
    msgEl.classList.add('hidden');
  }

  const noteEl = document.getElementById('pause-rewind-note');
  const left = Math.max(0, maxRewinds() - rewindsInPause);
  if(history.length === 0){
    noteEl.textContent = 'Ei peruttavia vuoroja.';
  } else if(left === 0){
    noteEl.textContent = 'Enempää vuoroja ei voi perua tällä tauolla.';
  } else {
    noteEl.textContent = `Voit perua vielä enintään ${left} ${left === 1 ? 'vuoron' : 'vuoroa'}.`;
  }
}

function undoTurnFromPause(){
  if(phase !== 'paused' || history.length === 0 || rewindsInPause >= maxRewinds()) return;
  history = undoLastEntry(history);
  rewindsInPause += 1;
  historyModifiedInPause = true;
  pendingOverrideText = null;
  document.getElementById('pause-answer-input').value = '';
  syncDerivedState();
  renderPausePanel('Vuoro peruttu.');
}

function markLastEntryOk(){
  if(phase !== 'paused' || history.length === 0) return;
  const last = history[history.length - 1];
  if(last.outcome === 'ok') return;

  const candidate = document.getElementById('pause-answer-input').value.trim();
  if(!candidate){
    renderPausePanel('Kirjoita ensin, mitä pelaaja sanoi.');
    return;
  }

  const prevUsed = deriveGameState(playerNames, history.slice(0, -1), currentAnswers().length).usedAnswers;
  const matched = matchAnswer(candidate, currentAnswers());

  if(matched){
    if(prevUsed.has(matched)){
      pendingOverrideText = null;
      renderPausePanel(`${capitalize(matched)} on jo sanottu — ei voida hyväksyä.`);
      return;
    }
    history = editLastEntry(history, {
      outcome: 'ok',
      raw: candidate,
      canonical: matched,
      reasonPrefix: null,
      override: false
    });
    historyModifiedInPause = true;
    pendingOverrideText = null;
    document.getElementById('pause-answer-input').value = '';
    syncDerivedState();
    renderPausePanel(`${capitalize(matched)} merkitty oikeaksi.`);
    return;
  }

  const norm = normalize(candidate);
  if(!hasLetters(norm)){
    pendingOverrideText = null;
    renderPausePanel('Vastauksessa pitää olla kirjaimia.');
    return;
  }
  if(prevUsed.has(norm)){
    pendingOverrideText = null;
    renderPausePanel(`${capitalize(norm)} on jo sanottu — ei voida hyväksyä.`);
    return;
  }

  pendingOverrideText = candidate;
  renderPausePanel(`"${candidate}" ei ole kategorian listalla. Voit hyväksyä sen silti.`);
}

function overrideLastEntryOk(){
  if(phase !== 'paused' || history.length === 0 || !pendingOverrideText) return;
  const norm = normalize(pendingOverrideText);
  const prevUsed = deriveGameState(playerNames, history.slice(0, -1), currentAnswers().length).usedAnswers;
  if(!hasLetters(norm) || prevUsed.has(norm)){
    pendingOverrideText = null;
    renderPausePanel('Vastausta ei voi hyväksyä (tyhjä tai jo sanottu).');
    return;
  }

  const raw = pendingOverrideText;
  history = editLastEntry(history, {
    outcome: 'ok',
    raw,
    canonical: norm,
    reasonPrefix: null,
    override: true
  });
  historyModifiedInPause = true;
  pendingOverrideText = null;
  document.getElementById('pause-answer-input').value = '';
  syncDerivedState();
  renderPausePanel(`"${capitalize(norm)}" hyväksytty poikkeuksena.`);
}

function markLastEntryWrong(){
  if(phase !== 'paused' || history.length === 0) return;
  const last = history[history.length - 1];
  if(last.outcome !== 'ok') return;
  const label = last.raw || last.canonical || '';
  history = editLastEntry(history, {
    outcome: 'invalid',
    canonical: null,
    reasonPrefix: `"${label}" merkittiin vääräksi.`,
    override: false
  });
  historyModifiedInPause = true;
  pendingOverrideText = null;
  syncDerivedState();
  renderPausePanel('Vuoro merkitty vääräksi.');
}

// ---------- SIGNAL (SOUND + LIGHT) ----------
// Show how the turn just taken went, on the handoff screen. The light and text
// are updated before the sound and independently of it, so they show even when
// audio is unavailable.
const SIGNAL_LABELS = { ok: 'Oikein', warn: 'Keltainen kortti', red: 'Punainen kortti' };

function showLastTurn(kind, text){
  document.getElementById('signal').className = 'signal ' + kind;
  document.getElementById('signal-label').textContent = SIGNAL_LABELS[kind];
  document.getElementById('feedback').textContent = text;
  // #feedback is still inside a hidden stage at this point, and screen readers
  // ignore changes in hidden live regions. #announcer is always rendered.
  document.getElementById('announcer').textContent = text;
  document.getElementById('last-turn').classList.remove('hidden');
  playTone(kind);
}

// For a new game, and after edits in the pause panel make the text untrue.
function clearLastTurn(){
  document.getElementById('last-turn').classList.add('hidden');
  document.getElementById('announcer').textContent = '';
  document.getElementById('feedback').textContent = '';
}

// Create or resume the AudioContext. Must be reached from a user gesture
// (mic button or submit), or browsers will refuse to start playback.
function ensureAudio(){
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if(!Ctx) return;
    if(!audioCtx) audioCtx = new Ctx();
    if(audioCtx.state === 'suspended') audioCtx.resume();
  } catch(e){
    audioCtx = null;
  }
}

// Tones are synthesised with oscillators -- no audio files, no libraries.
// Everything is wrapped so a missing or blocked AudioContext fails silently,
// leaving the light as the signal.
function playTone(kind){
  try{
    if(!audioCtx) return;
    const now = audioCtx.currentTime;
    if(kind === 'ok'){
      // A short two-note rising chime.
      tone(now, 660, 0.12, 0.18);
      tone(now + 0.1, 880, 0.14, 0.18);
    } else if(kind === 'warn'){
      // A single flat warning blip.
      tone(now, 330, 0.28, 0.22, 'square');
    } else if(kind === 'red'){
      // A distinct two-note descent, lower and longer.
      tone(now, 300, 0.2, 0.24, 'sawtooth');
      tone(now + 0.18, 160, 0.36, 0.24, 'sawtooth');
    } else if(kind === 'mic-on'){
      // Short ascending chirp when the mic opens.
      tone(now, 520, 0.06, 0.12);
      tone(now + 0.045, 780, 0.08, 0.12);
    } else if(kind === 'mic-off'){
      // Short descending chirp when the mic closes.
      tone(now, 640, 0.06, 0.11);
      tone(now + 0.045, 420, 0.08, 0.11);
    }
  } catch(e){
    /* audio is best-effort */
  }
}

function tone(startAt, freq, duration, gain, type){
  const osc = audioCtx.createOscillator();
  const amp = audioCtx.createGain();
  osc.type = type || 'sine';
  osc.frequency.setValueAtTime(freq, startAt);
  amp.gain.setValueAtTime(0, startAt);
  amp.gain.linearRampToValueAtTime(gain, startAt + 0.02);
  amp.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(amp).connect(audioCtx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.02);
}

function renderScoreboard(){
  if(!gameState) return;
  const board = document.getElementById('scoreboard');
  board.innerHTML = '';
  gameState.players.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'player-card' + (idx === gameState.currentIndex && !p.eliminated ? ' active' : '') + (p.eliminated ? ' eliminated' : '');

    const nameEl = document.createElement('div');
    nameEl.className = 'p-name';
    nameEl.textContent = p.name;

    const metaEl = document.createElement('div');
    metaEl.className = 'p-meta';

    const countEl = document.createElement('span');
    countEl.className = 'p-warnings';
    countEl.textContent = !p.eliminated ? warningCountLabel(p.warnings)
      : gameState.undecidedEliminations.includes(idx) ? 'Punainen kortti'
      : 'Pois pelistä';

    // Two chips, one per warning: the first fills yellow, the second red. The
    // text label above is what makes the colour readable without relying on it.
    const cardsEl = document.createElement('div');
    cardsEl.className = 'p-cards';
    for(let i=0;i<2;i++){
      const chip = document.createElement('div');
      const filled = i < p.warnings;
      chip.className = 'card-chip ' + (!filled ? 'empty' : (i === 0 ? 'yellow' : 'red'));
      cardsEl.appendChild(chip);
    }

    metaEl.append(countEl, cardsEl);
    row.append(nameEl, metaEl);
    board.appendChild(row);
  });
}

function capitalize(s){ return s.charAt(0).toUpperCase() + s.slice(1); }
