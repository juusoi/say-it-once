// ---------- STATE ----------
const TRANSITION_SECONDS = 5;
const TURN_SECONDS = 20;
const URGENT_SECONDS = 5; // the turn timer changes colour for the last few seconds
function getSpeechRecognition(){
  return window.SpeechRecognition || window.webkitSpeechRecognition;
}
const MIC_IDLE_HINT = getSpeechRecognition()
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
const typedPlayers = new Set();
let micOffTonePlayed = false;
let micScored = false;
// Bumped every time a turn or transition begins/ends. A speech result captured
// for an older turn carries that turn's id and is ignored, so a late result
// cannot be counted twice -- once by the timeout and once by the answer it
// eventually returns.
let turnId = 0;
let audioCtx = null;
// Kept outside resetGameState() so muting once persists across rematches.
let soundMuted = false;
let previousWarnings = [];
const recentCardChips = new Map();
let previousDroppedIndices = new Set();
const recentlyDropped = new Set();
let celebrationRafId = null;

function retriggerClass(el, className){
  if(!el) return;
  el.classList.remove(className);
  el.getBoundingClientRect();
  el.classList.add(className);
}

// ---------- SETUP SCREEN ----------
function syncCategoryTileSelection(){
  const tiles = document.querySelectorAll('#category-grid .category-tile');
  tiles.forEach((tile, idx) => {
    const selected = idx === selectedCategoryIndex;
    tile.setAttribute('aria-checked', selected ? 'true' : 'false');
    tile.setAttribute('tabindex', selected ? '0' : '-1');
  });
}

function renderCategoryGrid(){
  const grid = document.getElementById('category-grid');
  grid.innerHTML = '';
  if(CATEGORIES.length === 0) return;
  selectedCategoryIndex = Math.max(0, Math.min(selectedCategoryIndex, CATEGORIES.length - 1));

  CATEGORIES.forEach((cat, idx) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'category-tile';
    tile.setAttribute('role', 'radio');

    const nameEl = document.createElement('span');
    nameEl.className = 'category-tile-name';
    nameEl.textContent = cat.name;

    const countEl = document.createElement('span');
    countEl.className = 'category-tile-count';
    countEl.textContent = answerCountLabel(cat.answers.length);

    tile.append(nameEl, countEl);
    tile.addEventListener('click', () => {
      selectedCategoryIndex = idx;
      syncCategoryTileSelection();
    });
    tile.addEventListener('keydown', (e) => {
      let step = 0;
      if(e.key === 'ArrowRight' || e.key === 'ArrowDown') step = 1;
      else if(e.key === 'ArrowLeft' || e.key === 'ArrowUp') step = -1;
      if(step === 0) return;
      e.preventDefault();
      selectedCategoryIndex = (idx + step + CATEGORIES.length) % CATEGORIES.length;
      syncCategoryTileSelection();
      const nextTile = grid.children[selectedCategoryIndex];
      if(nextTile) nextTile.focus();
    });
    grid.appendChild(tile);
  });

  syncCategoryTileSelection();
}

function createCloseIcon(){
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for(const coords of [[6, 6, 18, 18], [18, 6, 6, 18]]){
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(coords[0]));
    line.setAttribute('y1', String(coords[1]));
    line.setAttribute('x2', String(coords[2]));
    line.setAttribute('y2', String(coords[3]));
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '2.4');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(line);
  }
  return svg;
}

function addPlayerInput(name="", animate=false){
  const row = document.createElement('div');
  row.className = animate ? 'player-row row-enter' : 'player-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Pelaajan nimi';
  input.value = name;
  input.addEventListener('keydown', (e) => {
    if(e.key !== 'Enter') return;
    e.preventDefault();
    const all = [...document.querySelectorAll('#player-inputs input')];
    const i = all.indexOf(input);
    if(i < all.length - 1){
      all[i + 1].focus();
    } else if(input.value.trim() !== ''){
      const nextInput = addPlayerInput("", true);
      nextInput.focus();
    } else if(all.filter(el => el.value.trim() !== '').length >= 2){
      startGame();
    }
  });

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'remove-btn';
  remove.setAttribute('aria-label', 'Poista pelaaja');
  remove.appendChild(createCloseIcon());
  remove.addEventListener('click', () => row.remove());

  row.append(input, remove);
  document.getElementById('player-inputs').appendChild(row);
  return input;
}
addPlayerInput(); addPlayerInput();
renderCategoryGrid();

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

// Wire all buttons via addEventListener instead of inline onclick= so the
// CSP can enforce script-src 'self' without 'unsafe-inline'.
document.getElementById('btn-add-player').addEventListener('click', () => addPlayerInput("", true));
document.getElementById('btn-open-admin').addEventListener('click', openAdmin);
document.getElementById('btn-start-game').addEventListener('click', startGame);
document.getElementById('btn-close-admin').addEventListener('click', closeAdmin);
document.getElementById('btn-save-admin').addEventListener('click', saveAdmin);
document.getElementById('mute-btn').addEventListener('click', toggleMute);
document.getElementById('pause-btn').addEventListener('click', pauseGame);
document.getElementById('mic-btn').addEventListener('click', toggleListening);
document.getElementById('btn-submit-manual').addEventListener('click', submitManual);
document.getElementById('btn-undo-turn').addEventListener('click', undoTurnFromPause);
document.getElementById('btn-mark-ok').addEventListener('click', markLastEntryOk);
document.getElementById('btn-override-ok').addEventListener('click', overrideLastEntryOk);
document.getElementById('btn-mark-wrong').addEventListener('click', markLastEntryWrong);
document.getElementById('btn-resume').addEventListener('click', resumeGame);
document.getElementById('btn-quit').addEventListener('click', quitGame);
document.getElementById('btn-confirm-quit').addEventListener('click', confirmQuitGame);
document.getElementById('btn-cancel-quit').addEventListener('click', cancelQuitConfirm);
document.getElementById('btn-new-game').addEventListener('click', resetGame);
document.getElementById('btn-pause-from-winner').addEventListener('click', openPauseFromWinner);

// The version is a single constant in js/version.js, shown in the footer so it
// is visible on every screen. Kept out of game logic entirely.
document.getElementById('version-line').textContent = `Versio ${APP_VERSION}`;

// Run on load as well as at game start: the setup screen is the one place where
// "your browser has no speech recognition" is useful before anyone commits to a game.
checkSpeechSupport();
syncMuteUI();
renderMicHint(MIC_IDLE_HINT);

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
  if(id !== 'winner-screen') stopWinnerCelebration();
  for(const screen of ['setup-screen', 'admin-screen', 'game-screen', 'winner-screen']){
    document.getElementById(screen).classList.toggle('hidden', screen !== id);
  }
  // The title and rules are for the setup screen; in a game they only push the
  // timer and the scoreboard down.
  document.getElementById('intro').classList.toggle('hidden', id !== 'setup-screen');
  document.body.dataset.screen = id;
  // Fade game-screen without translating it so header buttons (Tauko/Äänet)
  // never shift out from under a pointer or click action on game start.
  retriggerClass(document.getElementById(id), id === 'game-screen' ? 'screen-fade' : 'stage-enter');

  // Move focus to a safe non-input landmark so screen-reader and keyboard users
  // land on the active view without trapping Spacebar push-to-talk in #manual-input.
  const focusTargets = {
    'setup-screen': 'setup-screen',
    'admin-screen': 'admin-json',
    'game-screen': 'game-screen',
    'winner-screen': 'winner-text'
  };
  const target = document.getElementById(focusTargets[id]);
  if(target && typeof target.focus === 'function'){
    target.focus({ preventScroll: true });
  }
}

function syncDerivedState(){
  gameState = deriveGameState(playerNames, history, currentAnswers().length);
  gameState.players.forEach((p, idx) => {
    const prev = previousWarnings[idx] || 0;
    if(p.warnings > prev){
      recentCardChips.set(idx, p.warnings - 1);
    } else if(p.warnings < prev){
      recentCardChips.delete(idx);
    }
  });
  previousWarnings = gameState.players.map(p => p.warnings);
  const { eliminated } = partitionScoreboardPlayers(gameState);
  const currentDropped = new Set(eliminated.map(e => e.index));
  recentlyDropped.clear();
  for(const idx of currentDropped){
    if(!previousDroppedIndices.has(idx)) recentlyDropped.add(idx);
  }
  previousDroppedIndices = currentDropped;
  const indicator = document.getElementById('round-indicator');
  indicator.textContent = gameState.suddenDeath
    ? `Kierros ${gameState.round} · Jatkokierros`
    : `Kierros ${gameState.round}`;
  const wordsCounter = document.getElementById('used-words-counter');
  if(wordsCounter){
    wordsCounter.textContent = usedWordCountLabel(gameState.usedAnswers.size);
  }
  renderScoreboard();
}

function showGameStage(stageName){
  const map = {
    transition: 'transition-stage',
    turn: 'turn-stage',
    paused: 'pause-panel'
  };
  document.getElementById('transition-stage').classList.toggle('hidden', stageName !== 'transition');
  document.getElementById('turn-stage').classList.toggle('hidden', stageName !== 'turn');
  document.getElementById('pause-panel').classList.toggle('hidden', stageName !== 'paused');
  document.getElementById('pause-btn').classList.toggle('hidden', stageName === 'paused');
  retriggerClass(document.getElementById(map[stageName]), 'stage-enter');
}

function setQuitConfirmOpen(open){
  const show = Boolean(open) && !gameState?.gameOver;
  document.getElementById('quit-confirm').classList.toggle('hidden', !show);
  document.getElementById('btn-quit').classList.toggle('hidden', show || Boolean(gameState?.gameOver));
}

function resetPauseState(){
  rewindsInPause = 0;
  historyModifiedInPause = false;
  pendingOverrideText = null;
  lastSyncedPauseEntry = null;
  document.getElementById('pause-answer-input').value = '';
  document.getElementById('quit-confirm').classList.add('hidden');
}

function resetGameState(){
  clearTimer();
  stopListening();
  stopWinnerCelebration();
  phase = 'idle';
  pausedFromPhase = null;
  remainingMs = 0;
  phaseDeadline = 0;
  history = [];
  playerNames = [];
  gameState = null;
  previousWarnings = [];
  recentCardChips.clear();
  previousDroppedIndices = new Set();
  recentlyDropped.clear();
  spacePhysicallyDown = false;
  typedPlayers.clear();
  document.getElementById('turn-stage').classList.remove('urgent');
  clearSwearJar();
  resetPauseState();
}

function startGame(){
  selectedCategoryIndex = Math.max(0, Math.min(selectedCategoryIndex, CATEGORIES.length - 1));
  const inputs = [...document.querySelectorAll('#player-inputs input')];
  const { names, error } = validatePlayerNames(inputs.map(i => i.value));
  const errEl = document.getElementById('setup-error');
  if(error){
    errEl.textContent = error;
    retriggerClass(errEl, 'shake');
    return;
  }
  errEl.textContent = '';
  ensureAudio();
  resetGameState();
  playerNames = names;
  syncDerivedState();
  showScreen('game-screen');
  document.getElementById('manual-input').value = '';
  document.getElementById('category-name').textContent = CATEGORIES[selectedCategoryIndex].name;
  clearLastTurn();
  startTransition();
  checkSpeechSupport();
}

// Leaving mid-game throws the turn history away, so confirm inline. Player names
// stay filled in on the setup screen.
function quitGame(){
  if(phase !== 'paused' || !gameState || gameState.gameOver) return;
  setQuitConfirmOpen(true);
  document.getElementById('btn-cancel-quit').focus();
}

function cancelQuitConfirm(){
  if(phase !== 'paused') return;
  setQuitConfirmOpen(false);
  document.getElementById('btn-quit').focus();
}

function confirmQuitGame(){
  if(phase !== 'paused' || !gameState || gameState.gameOver) return;
  resetGame();
}

function resetGame(){
  resetGameState();
  document.getElementById('manual-input').value = '';
  clearLastTurn();
  showScreen('setup-screen');
  renderCategoryGrid();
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
  renderCategoryGrid();
}

// ---------- SPEECH ----------
function checkSpeechSupport(){
  const SR = getSpeechRecognition();
  const warn = document.getElementById('unsupported-warning');
  if(!SR){
    warn.classList.remove('hidden');
    document.getElementById('mic-btn').disabled = true;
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

function renderMicHint(hintText){
  const hint = document.getElementById('mic-hint');
  if(hintText === MIC_IDLE_HINT && getSpeechRecognition()){
    const kbd = document.createElement('kbd');
    kbd.className = 'keycap';
    kbd.textContent = 'välilyöntiä';
    hint.replaceChildren(
      document.createTextNode('Paina nappia tai pidä '),
      kbd,
      document.createTextNode(' pohjassa puhuessasi')
    );
    return;
  }
  hint.textContent = hintText;
}

function setMicUI(listening, hintText, processing = false){
  const btn = document.getElementById('mic-btn');
  btn.classList.toggle('listening', listening);
  btn.classList.toggle('processing', !listening && processing);
  btn.setAttribute('aria-pressed', listening ? 'true' : 'false');
  btn.setAttribute('aria-label', listening ? 'Lopeta kuuntelu' : 'Käynnistä mikrofoni');
  document.getElementById('mic-state').textContent = listening
    ? 'Mikrofoni päällä'
    : processing ? 'Tunnistetaan…' : 'Mikrofoni pois';
  if(hintText !== undefined){
    renderMicHint(hintText);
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
  const SR = getSpeechRecognition();
  if(!SR || phase !== 'turn' || !gameState || gameState.gameOver) return;
  if(gameState.currentIndex !== null) typedPlayers.delete(gameState.currentIndex);
  // The mic press is a user gesture, so it is where the AudioContext is
  // allowed to be created or resumed. Browsers block autoplay otherwise.
  ensureAudio();
  // Already listening: constructing a second recognizer over the live one and
  // calling start() again throws InvalidStateError.
  if(recognizer){
    if(micStopping){
      queuedListen = viaSpace ? 'space' : 'button';
      setMicUI(false, "Hetki, mikrofoni avautuu uudelleen…", true);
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
    handleAnswer(pickBestAlternative(event.results[0], currentAnswers()));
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
  } catch {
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
  setMicUI(false, "Hetki, tunnistan puhetta…", true);
  try{ recognizer.stop(); } catch { /* already stopped */ }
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
  try{ r.abort(); } catch { /* already stopped */ }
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
  if(e.code === 'Escape'){
    if(e.ctrlKey || e.metaKey || e.altKey) return;
    if(isTypingTarget(e.target)) return;
    if(document.getElementById('game-screen').classList.contains('hidden')) return;
    if(phase === 'paused'){
      e.preventDefault();
      if(!document.getElementById('quit-confirm').classList.contains('hidden')){
        cancelQuitConfirm();
      } else {
        resumeGame();
      }
      return;
    }
    if(isActivePlayPhase()){
      e.preventDefault();
      pauseGame();
    }
    return;
  }
  if(e.code !== 'Space') return;
  if(!isActivePlayPhase() || isTypingTarget(e.target)) return;
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  const SR = getSpeechRecognition();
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
  if(gameState && gameState.currentIndex !== null) typedPlayers.add(gameState.currentIndex);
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

// ---------- GAME LOGIC ----------
function handleAnswer(raw){
  if(phase !== 'turn' || !gameState || gameState.gameOver) return;
  const matched = matchAnswer(raw, currentAnswers());
  recordTurn(classifyAnswer(raw, matched, gameState.usedAnswers));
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

  const winnerText = document.getElementById('winner-text');
  winnerText.textContent = winnerHeadline(gameState);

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
  playTone('victory');
  startWinnerCelebration();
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

    card.append(header);
    if(p.eliminated && p.eliminatedRound !== null){
      const droppedEl = document.createElement('div');
      droppedEl.className = 'result-dropped';
      droppedEl.textContent = eliminatedRoundLabel(p.eliminatedRound);
      card.append(droppedEl);
    }
    card.append(answersEl);
    list.appendChild(card);
  });

  renderSwearJar();
}

function clearSwearJar(){
  const jar = document.getElementById('swear-jar');
  if(!jar) return;
  jar.classList.add('hidden');
  document.getElementById('swear-jar-heading').textContent = '';
  document.getElementById('swear-jar-count').textContent = '';
  document.getElementById('swear-jar-players').replaceChildren();
  document.getElementById('swear-jar-top-donor').textContent = '';
  document.getElementById('swear-jar-most-expensive').textContent = '';
  for(const coin of jar.querySelectorAll('.jar-coin')){
    coin.classList.remove('visible');
  }
}

function renderSwearJar(){
  const stats = deriveSwearJar(playerNames, history);
  if(stats.total <= 0){
    clearSwearJar();
    return;
  }

  const jar = document.getElementById('swear-jar');
  clearSwearJar();
  document.getElementById('swear-jar-heading').textContent = `Kirosanapurkki: ${stats.total} mk`;
  document.getElementById('swear-jar-count').textContent = `Kirosanoja: ${swearCountLabel(stats.swearCount)}`;

  const list = document.getElementById('swear-jar-players');
  for(const player of stats.players){
    const li = document.createElement('li');
    li.textContent = `${player.name}: ${player.total} mk`;
    list.appendChild(li);
  }

  document.getElementById('swear-jar-top-donor').textContent = formatTopDonorsLine(stats.topDonors);
  document.getElementById('swear-jar-most-expensive').textContent = formatMostExpensiveLine(stats.mostExpensive);

  const coins = jar.querySelectorAll('.jar-coin');
  for(let i = 0; i < coins.length && i < stats.coins; i++){
    coins[i].classList.add('visible');
  }
  jar.classList.remove('hidden');
}

// ---------- PHASE TIMERS (TRANSITION & TURN) ----------
function startTransition(durationMs){
  stopListening();
  clearTimer();
  turnId += 1;
  document.getElementById('manual-input').value = '';
  if(!gameState || gameState.gameOver) return;

  phase = 'transition';
  document.getElementById('turn-stage').classList.remove('urgent');
  showGameStage('transition');

  const banner = document.getElementById('new-round-banner');
  const droppedNotice = document.getElementById('round-dropped-notice');
  if(gameState.isNewRound){
    banner.textContent = gameState.suddenDeath
      ? 'Kaikki saivat punaisen kortin — jatkokierros alkaa!'
      : `Kierros ${gameState.round} alkaa!`;
    banner.classList.toggle('sudden-death', gameState.suddenDeath);
    banner.classList.remove('hidden');

    const droppedNames = !gameState.suddenDeath
      ? gameState.players
        .filter(p => p.eliminated && p.eliminatedRound === gameState.round - 1)
        .map(p => p.name)
      : [];
    const droppedText = roundDroppedMessage(droppedNames);
    if(droppedText){
      droppedNotice.textContent = droppedText;
      droppedNotice.classList.remove('hidden');
    } else {
      droppedNotice.textContent = '';
      droppedNotice.classList.add('hidden');
    }
  } else {
    banner.classList.add('hidden');
    droppedNotice.textContent = '';
    droppedNotice.classList.add('hidden');
  }

  document.getElementById('transition-player-name').textContent =
    gameState.players[gameState.currentIndex].name;
  renderScoreboard();

  const ms = durationMs !== undefined ? durationMs : TRANSITION_SECONDS * 1000;
  runPhaseTimer(ms, 'transition-timer', 'transition-meter', () => startTurn());
}

// Every active turn begins here, and only here: when the 5-second transition
// finishes or when resuming a paused turn.
function startTurn(durationMs){
  stopListening();
  clearTimer();
  if(!gameState || gameState.gameOver) return;

  phase = 'turn';
  turnId += 1;
  recentCardChips.clear();
  recentlyDropped.clear();
  showGameStage('turn');
  document.getElementById('announcer').textContent = '';
  // An error hint belongs to the player who got it, not to the next one.
  setMicUI(false, MIC_IDLE_HINT);
  document.getElementById('current-player-name').textContent =
    gameState.players[gameState.currentIndex].name;
  renderScoreboard();

  const ms = durationMs !== undefined ? durationMs : TURN_SECONDS * 1000;
  runPhaseTimer(ms, 'timer', 'turn-meter', () => handleTimeout());

  // If the turn already expired (e.g. resumed after deadline), do not open the
  // mic or move focus.
  if(phase !== 'turn') return;
  if(durationMs === undefined) playTone('turn-open');

  const SR = getSpeechRecognition();
  if(spacePhysicallyDown && SR && !isTypingTarget(document.activeElement)){
    spaceHolding = true;
    startListening(true);
  } else if(typedPlayers.has(gameState.currentIndex) || !SR){
    document.getElementById('manual-input').focus();
  }
}

function updateLedMeter(meterId, remainingSeconds, isUrgent){
  const meter = document.getElementById(meterId);
  if(!meter) return;
  const segs = meter.children;
  for(let i = 0; i < segs.length; i++){
    const lit = i < remainingSeconds;
    const edge = lit && i === remainingSeconds - 1;
    segs[i].classList.toggle('lit', lit);
    segs[i].classList.toggle('urgent', lit && isUrgent);
    segs[i].classList.toggle('edge', edge);
  }
}

function runPhaseTimer(durationMs, timerElId, meterId, onExpire){
  clearTimer();
  remainingMs = Math.max(0, durationMs);
  phaseDeadline = Date.now() + remainingMs;
  let lastShown = -1;
  const timerEl = document.getElementById(timerElId);
  const turnStageEl = document.getElementById('turn-stage');

  const tick = () => {
    remainingMs = Math.max(0, phaseDeadline - Date.now());
    const seconds = Math.ceil(remainingMs / 1000);
    if(seconds !== lastShown){
      lastShown = seconds;
      const urgent = phase === 'turn' && seconds <= URGENT_SECONDS;
      timerEl.textContent = `${seconds} s`;
      timerEl.classList.toggle('urgent', urgent);
      if(phase === 'transition' && seconds >= 1 && seconds <= 3){
        retriggerClass(timerEl, 'tick-pop');
        playTone('handoff-tick');
      }
      if(phase === 'turn'){
        turnStageEl.classList.toggle('urgent', urgent);
        if(urgent && seconds >= 1) playTone('urgent-tick');
      }
      updateLedMeter(meterId, seconds, urgent);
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
  document.getElementById('turn-stage').classList.remove('urgent');
  clearSwearJar();
  resetPauseState();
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
  resetPauseState();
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

function renderPausePanel(messageText){
  const summaryEl = document.getElementById('pause-summary');
  if(gameState.gameOver){
    summaryEl.textContent = 'Peli on päättynyt. Voit vielä korjata tai perua viimeisiä vuoroja.';
  } else {
    const nextName = gameState.players[gameState.currentIndex].name;
    summaryEl.textContent = `Seuraavaksi vuorossa: ${nextName}`;
  }
  document.getElementById('btn-resume').textContent = gameState.gameOver ? 'Näytä tulokset' : 'Jatka peliä';
  setQuitConfirmOpen(false);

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
    detailsEl.textContent = describeEntry(last, playerNames);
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

  const candidate = document.getElementById('pause-answer-input').value;
  const prevUsed = deriveGameState(playerNames, history.slice(0, -1), currentAnswers().length).usedAnswers;
  const decision = evaluateModeratorAccept(candidate, prevUsed, {
    match: (w) => matchAnswer(w, currentAnswers()),
    normalize,
    hasLetters
  });

  if(decision.status === 'accept'){
    history = editLastEntry(history, decision.entryPatch);
    historyModifiedInPause = true;
    pendingOverrideText = null;
    document.getElementById('pause-answer-input').value = '';
    syncDerivedState();
    renderPausePanel(decision.message);
    return;
  }

  if(decision.status === 'needs_override'){
    pendingOverrideText = decision.pendingText;
    renderPausePanel(decision.message);
    return;
  }

  pendingOverrideText = null;
  renderPausePanel(decision.message);
}

function overrideLastEntryOk(){
  if(phase !== 'paused' || history.length === 0 || !pendingOverrideText) return;
  const prevUsed = deriveGameState(playerNames, history.slice(0, -1), currentAnswers().length).usedAnswers;
  const decision = evaluateModeratorOverride(pendingOverrideText, prevUsed, { normalize, hasLetters });

  if(decision.status !== 'accept'){
    pendingOverrideText = null;
    renderPausePanel(decision.message);
    return;
  }

  history = editLastEntry(history, decision.entryPatch);
  historyModifiedInPause = true;
  pendingOverrideText = null;
  document.getElementById('pause-answer-input').value = '';
  syncDerivedState();
  renderPausePanel(decision.message);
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
  const lastTurnEl = document.getElementById('last-turn');
  const stageEl = document.getElementById('transition-stage');
  document.getElementById('signal').className = 'signal ' + kind;
  document.getElementById('signal-label').textContent = SIGNAL_LABELS[kind];
  document.getElementById('feedback').textContent = text;
  // #feedback is still inside a hidden stage at this point, and screen readers
  // ignore changes in hidden live regions. #announcer is always rendered.
  document.getElementById('announcer').textContent = text;
  lastTurnEl.classList.remove('hidden', 'verdict-ok', 'verdict-warn', 'verdict-red');
  lastTurnEl.classList.add('verdict-' + kind);
  stageEl.classList.remove('verdict-ok', 'verdict-warn', 'verdict-red');
  stageEl.classList.add('verdict-' + kind);
  retriggerClass(lastTurnEl, 'animate');
  playTone(kind);
}

// For a new game, and after edits in the pause panel make the text untrue.
function clearLastTurn(){
  const lastTurnEl = document.getElementById('last-turn');
  lastTurnEl.classList.add('hidden');
  lastTurnEl.classList.remove('verdict-ok', 'verdict-warn', 'verdict-red', 'animate');
  document.getElementById('transition-stage').classList.remove('verdict-ok', 'verdict-warn', 'verdict-red');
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
  } catch {
    audioCtx = null;
  }
}

function toggleMute(){
  soundMuted = !soundMuted;
  syncMuteUI();
}

function syncMuteUI(){
  const btn = document.getElementById('mute-btn');
  btn.classList.toggle('muted', soundMuted);
  btn.setAttribute('aria-pressed', soundMuted ? 'true' : 'false');
  btn.setAttribute('aria-label', soundMuted ? 'Poista mykistys' : 'Mykistä äänet');
  document.getElementById('mute-label').textContent = soundMuted ? 'Mykistetty' : 'Äänet';
}

// Tones are synthesised with filtered oscillators -- no audio files, no
// libraries. Everything is wrapped so a missing or blocked AudioContext fails
// silently, leaving the light as the signal.
function playTone(kind){
  try{
    if(soundMuted || !audioCtx) return;
    const now = audioCtx.currentTime;
    if(kind === 'ok'){
      // Warm two-note studio chime with a soft octave shimmer.
      voice(now, 587.33, 0.22, 0.14, { type: 'triangle', cutoff: 2600 });
      voice(now, 1174.66, 0.18, 0.045, { type: 'sine', cutoff: 3400 });
      voice(now + 0.09, 880, 0.3, 0.15, { type: 'triangle', cutoff: 2800 });
      voice(now + 0.09, 1760, 0.24, 0.04, { type: 'sine', cutoff: 3800 });
    } else if(kind === 'warn'){
      // Filtered, woody double-tone studio buzzer.
      voice(now, 290, 0.13, 0.15, { type: 'triangle', cutoff: 950 });
      voice(now, 220, 0.13, 0.1, { type: 'sawtooth', cutoff: 650 });
      voice(now + 0.12, 245, 0.22, 0.15, { type: 'triangle', cutoff: 820 });
    } else if(kind === 'red'){
      // Deeper resonant studio horn descent.
      voice(now, 275, 0.24, 0.16, { type: 'sawtooth', cutoff: 680, endFreq: 255 });
      voice(now, 137.5, 0.26, 0.14, { type: 'triangle', cutoff: 420 });
      voice(now + 0.19, 165, 0.44, 0.18, { type: 'sawtooth', cutoff: 520, endFreq: 138 });
      voice(now + 0.19, 82.5, 0.46, 0.15, { type: 'triangle', cutoff: 320 });
    } else if(kind === 'mic-on'){
      // Crisp broadcast mic-relay ascending cue.
      voice(now, 520, 0.06, 0.09, { type: 'sine', cutoff: 2200, endFreq: 640 });
      voice(now + 0.04, 780, 0.08, 0.09, { type: 'triangle', cutoff: 2400 });
    } else if(kind === 'mic-off'){
      // Soft descending mic-relay release.
      voice(now, 640, 0.055, 0.08, { type: 'sine', cutoff: 2000, endFreq: 480 });
      voice(now + 0.04, 420, 0.075, 0.075, { type: 'triangle', cutoff: 1600 });
    } else if(kind === 'handoff-tick'){
      // Subtle rhythmic studio tick during the 3-2-1 handoff.
      voice(now, 740, 0.045, 0.055, { type: 'sine', cutoff: 2000, endFreq: 620 });
    } else if(kind === 'turn-open'){
      // Crisp soft "on-air" cue when the turn opens.
      voice(now, 523.25, 0.14, 0.09, { type: 'triangle', cutoff: 2400 });
      voice(now + 0.055, 783.99, 0.2, 0.1, { type: 'sine', cutoff: 2800 });
    } else if(kind === 'urgent-tick'){
      // Restrained final-5-seconds clock tick.
      voice(now, 920, 0.04, 0.05, { type: 'triangle', cutoff: 2200, endFreq: 760 });
    } else if(kind === 'victory'){
      // Warm 3-note studio chord resolving right after the final turn tone.
      const base = now + 0.26;
      voice(base, 523.25, 0.65, 0.1, { type: 'triangle', cutoff: 2400 });
      voice(base + 0.08, 659.25, 0.65, 0.09, { type: 'triangle', cutoff: 2600 });
      voice(base + 0.16, 783.99, 0.8, 0.1, { type: 'triangle', cutoff: 2800 });
      voice(base + 0.16, 1046.5, 0.72, 0.05, { type: 'sine', cutoff: 3400 });
    }
  } catch {
    /* audio is best-effort */
  }
}

function voice(startAt, freq, duration, gain, opts = {}){
  const osc = audioCtx.createOscillator();
  const amp = audioCtx.createGain();
  osc.type = opts.type || 'sine';
  osc.frequency.setValueAtTime(freq, startAt);
  if(opts.endFreq){
    osc.frequency.exponentialRampToValueAtTime(opts.endFreq, startAt + duration);
  }
  amp.gain.setValueAtTime(0, startAt);
  amp.gain.linearRampToValueAtTime(gain, startAt + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  let tail = osc;
  if(opts.cutoff && typeof audioCtx.createBiquadFilter === 'function'){
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(opts.cutoff, startAt);
    tail = osc.connect(filter);
  }
  tail.connect(amp).connect(audioCtx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.02);
}

// ---------- WINNER CELEBRATION (SUBTLE CHAMPAGNE-GOLD GLINTS) ----------
function stopWinnerCelebration(){
  if(celebrationRafId !== null){
    cancelAnimationFrame(celebrationRafId);
    celebrationRafId = null;
  }
  const canvas = document.getElementById('winner-celebration');
  if(!canvas) return;
  const ctx = canvas.getContext('2d');
  if(ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function startWinnerCelebration(){
  stopWinnerCelebration();
  if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.getElementById('winner-celebration');
  if(!canvas) return;
  const ctx = canvas.getContext('2d');
  if(!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || 620));
  const height = Math.max(1, Math.round(rect.height || 420));
  canvas.width = width;
  canvas.height = height;

  const originX = width / 2;
  const originY = Math.min(82, height * 0.22);
  const colors = ['#f7c948', '#ffe380', '#fff4cc', '#d4a22c'];
  const particles = Array.from({ length: 28 }, (_, i) => {
    const spread = (i / 27) * Math.PI * 1.15 - Math.PI * 1.075;
    const angle = spread + (Math.random() - 0.5) * 0.22;
    const speed = 75 + Math.random() * 145;
    return {
      x: originX + (Math.random() - 0.5) * 24,
      y: originY + (Math.random() - 0.5) * 14,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 35,
      size: 2.2 + Math.random() * 2.6,
      rot: Math.random() * Math.PI,
      vrot: (Math.random() - 0.5) * 5,
      color: colors[i % colors.length],
      life: 0,
      maxLife: 1.7 + Math.random() * 0.7
    };
  });

  let lastTs = null;
  const frame = (ts) => {
    if(lastTs === null) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;

    ctx.clearRect(0, 0, width, height);
    let alive = 0;
    for(const p of particles){
      p.life += dt;
      if(p.life >= p.maxLife) continue;
      alive += 1;
      p.vy += 170 * dt;
      p.vx *= 1 - 0.55 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;

      const t = p.life / p.maxLife;
      const alpha = t < 0.7 ? 1 : (1 - t) / 0.3;
      ctx.save();
      ctx.globalAlpha = Math.max(0, alpha * 0.85);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
      ctx.restore();
    }

    if(alive > 0){
      celebrationRafId = requestAnimationFrame(frame);
    } else {
      ctx.clearRect(0, 0, width, height);
      celebrationRafId = null;
    }
  };

  celebrationRafId = requestAnimationFrame(frame);
}

function createPlayerCard(entry, animateDrop){
  const { player: p, index: idx, isUndecided } = entry;
  const row = document.createElement('div');
  row.className = 'player-card'
    + (idx === gameState.currentIndex && !p.eliminated ? ' active' : '')
    + (p.eliminated ? ' eliminated' : '')
    + (animateDrop ? ' just-dropped' : '');

  const infoEl = document.createElement('div');
  infoEl.className = 'p-info';

  const nameEl = document.createElement('div');
  nameEl.className = 'p-name';
  nameEl.textContent = p.name;
  infoEl.appendChild(nameEl);

  if(p.eliminated && !isUndecided && p.eliminatedRound !== null){
    const droppedEl = document.createElement('div');
    droppedEl.className = 'p-dropped';
    droppedEl.textContent = eliminatedRoundLabel(p.eliminatedRound);
    infoEl.appendChild(droppedEl);
  }

  const metaEl = document.createElement('div');
  metaEl.className = 'p-meta';

  const countEl = document.createElement('span');
  countEl.className = 'p-warnings';
  countEl.textContent = !p.eliminated ? warningCountLabel(p.warnings)
    : isUndecided ? 'Punainen kortti'
    : 'Pois pelistä';

  // Two chips, one per warning: the first fills yellow, the second red. The
  // text label above is what makes the colour readable without relying on it.
  const cardsEl = document.createElement('div');
  cardsEl.className = 'p-cards';
  const recentChipIdx = recentCardChips.get(idx);
  for(let i=0;i<2;i++){
    const chip = document.createElement('div');
    const filled = i < p.warnings;
    const justEarned = filled && i === recentChipIdx;
    chip.className = 'card-chip '
      + (!filled ? 'empty' : (i === 0 ? 'yellow' : 'red'))
      + (justEarned ? ' just-earned' : '');
    cardsEl.appendChild(chip);
  }

  metaEl.append(countEl, cardsEl);
  row.append(infoEl, metaEl);
  return row;
}

function renderScoreboard(){
  if(!gameState) return;
  const board = document.getElementById('scoreboard');
  const eliminatedSection = document.getElementById('eliminated-section');
  const eliminatedBoard = document.getElementById('eliminated-scoreboard');
  const { active, eliminated } = partitionScoreboardPlayers(gameState);

  board.innerHTML = '';
  for(const entry of active){
    board.appendChild(createPlayerCard(entry, false));
  }

  eliminatedBoard.innerHTML = '';
  for(const entry of eliminated){
    eliminatedBoard.appendChild(createPlayerCard(entry, recentlyDropped.has(entry.index)));
  }
  eliminatedSection.classList.toggle('hidden', eliminated.length === 0);
}
