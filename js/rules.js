// Pure warning/card rules: no DOM, no globals, no browser APIs.
//
// Separate from game.js for the same reason as matching.js -- game.js runs
// top-level code against the DOM and can never be imported, while the
// warning-to-card decision and its Finnish wording are pure and are exactly
// where a bug would hide. Loaded as a classic script before game.js, so the
// file:// workflow is unaffected. See README.md.

// One warning is a yellow card, two are red and out. This is the single place
// that decides which card a warning count earns; game.js never compares the
// count itself.
function cardForWarnings(warnings){
  if(warnings >= 2) return 'red';
  if(warnings === 1) return 'yellow';
  return 'none';
}

// Finnish singular only at exactly one: "1 varoitus" but "0 varoitusta" and
// "2 varoitusta".
function warningCountLabel(warnings){
  return `${warnings} ${warnings === 1 ? 'varoitus' : 'varoitusta'}`;
}

// The feedback line for a warning. `prefix` is the reason-specific half
// (e.g. which answer was rejected); the card phrase is appended here so the
// yellow and red wording can never diverge between callers. `isOut` is
// false for a red card that has not (or not yet) eliminated the player: if the
// whole round goes red, sudden death puts everyone back in.
function warningMessage(prefix, warnings, isOut = true){
  const card = cardForWarnings(warnings);
  if(card === 'red') return `${prefix} Punainen kortti${isOut ? ' — pois pelistä' : ''}.`;
  if(card === 'yellow') return `${prefix} Keltainen kortti.`;
  return prefix;
}

// Finnish singular only at exactly one: "1 vastaus" but "0 vastausta" and
// "2 vastausta".
function answerCountLabel(count){
  return `${count} ${count === 1 ? 'vastaus' : 'vastausta'}`;
}

// Finnish singular only at exactly one: "1 sana sanottu" vs "0 sanaa sanottu" / "2 sanaa sanottu".
function usedWordCountLabel(count){
  return `${count} ${count === 1 ? 'sana' : 'sanaa'} sanottu`;
}

// Finnish wording for when a confirmed eliminated player dropped out.
function eliminatedRoundLabel(round){
  return `Putosi kierroksella ${round}`;
}

// Finnish notice for players who dropped out when the previous round closed.
// Uses only player names so earlier answered words are never revealed mid-game.
function roundDroppedMessage(names){
  if(!names || names.length === 0) return '';
  if(names.length === 1) return `${names[0]} putosi pelistä.`;
  return `${names.slice(0, -1).join(', ')} ja ${names[names.length - 1]} putosivat pelistä.`;
}

// Shown on the end-of-game screen when the final elimination ends the match
// (e.g. down to two players), so the reason for the decisive red card is not
// hidden by the immediate screen switch.
function eliminationReasonMessage(playerName, prefix, warnings){
  return `${playerName}: ${warningMessage(prefix, warnings)}`;
}

// Order players for the end-of-category results: survivors first (most
// accepted answers, then fewest warnings), then eliminated players in reverse
// elimination order so the runner-up is second and the first out is last.
function rankPlayers(list){
  return list
    .map((player, index) => ({ player, index }))
    .sort((a, b) => {
      const pa = a.player;
      const pb = b.player;
      if(pa.eliminated !== pb.eliminated) return pa.eliminated ? 1 : -1;
      if(pa.eliminated){
        const elimDiff = (pb.eliminatedAt || 0) - (pa.eliminatedAt || 0);
        if(elimDiff !== 0) return elimDiff;
      }
      const ansDiff = (pb.answers ? pb.answers.length : 0) - (pa.answers ? pa.answers.length : 0);
      if(ansDiff !== 0) return ansDiff;
      const warnDiff = (pa.warnings || 0) - (pb.warnings || 0);
      if(warnDiff !== 0) return warnDiff;
      return a.index - b.index;
    })
    .map(entry => entry.player);
}

// Split players into the active round list and the confirmed-eliminated
// ("Roskis") list. Players red-carded during an unfinished round stay in
// `active` until the round closes, because sudden death can still reinstate
// them. Confirmed dropouts are ordered most-recently-eliminated first,
// matching the reverse elimination order used by rankPlayers().
function partitionScoreboardPlayers(state){
  const undecided = new Set(state.undecidedEliminations || []);
  const active = [];
  const eliminated = [];
  state.players.forEach((player, index) => {
    const isUndecided = player.eliminated && undecided.has(index);
    if(player.eliminated && !isUndecided){
      eliminated.push({ player, index, isUndecided: false });
    } else {
      active.push({ player, index, isUndecided });
    }
  });
  eliminated.sort((a, b) => {
    const elimDiff = (b.player.eliminatedAt || 0) - (a.player.eliminatedAt || 0);
    if(elimDiff !== 0) return elimDiff;
    return a.index - b.index;
  });
  return { active, eliminated };
}

// Replay an ordered turn history into the complete, deterministic game state.
// Keeping this pure (and deriving everything from `history` rather than mutating
// counters ad hoc) means multi-step undo and right <-> wrong edits automatically
// recompute warnings, red cards, sudden death, usedAnswers and turn order.
//
// Each history entry has the shape:
//   {
//     round: 1,
//     playerIndex: 0,
//     outcome: 'ok' | 'invalid' | 'duplicate' | 'timeout',
//     raw: 'helsingissä',      // spoken/typed text, or null for timeout
//     canonical: 'helsinki',   // non-null only when outcome === 'ok'
//     reasonPrefix: '...',     // Finnish reason prefix when outcome !== 'ok'
//     override: false          // true when accepted via moderator override (off-list)
//   }
function deriveGameState(playerNames, history, totalCategoryAnswers){
  const players = playerNames.map(name => ({
    name,
    warnings: 0,
    eliminated: false,
    eliminatedAt: null,
    eliminatedRound: null,
    answers: []
  }));
  const usedAnswers = new Set();
  // Track listed category answers separately from moderator overrides so
  // off-list overrides still block duplicates without prematurely exhausting
  // the category list.
  const listedUsedAnswers = new Set();
  let eliminationOrder = 0;
  let round = 1;
  let suddenDeath = false;
  let roundParticipants = players.map((_, idx) => idx);
  let roundQueue = [...roundParticipants];
  let roundEliminations = [];
  let lastEliminationReasons = [];
  let gameOver = false;
  let endReason = null;

  for(const entry of history){
    if(gameOver) break;
    const pIdx = entry.playerIndex;
    const player = players[pIdx];
    if(!player) continue;

    const qIdx = roundQueue.indexOf(pIdx);
    if(qIdx !== -1) roundQueue.splice(qIdx, 1);

    if(entry.outcome === 'ok'){
      if(entry.canonical){
        usedAnswers.add(entry.canonical);
        if(!entry.override) listedUsedAnswers.add(entry.canonical);
        player.answers.push(entry.canonical);
      }
      if(typeof totalCategoryAnswers === 'number' && totalCategoryAnswers > 0 && listedUsedAnswers.size >= totalCategoryAnswers){
        gameOver = true;
        endReason = 'all_answered';
        lastEliminationReasons = [];
        break;
      }
    } else {
      player.warnings += 1;
      if(cardForWarnings(player.warnings) === 'red'){
        player.eliminated = true;
        eliminationOrder += 1;
        player.eliminatedAt = eliminationOrder;
        player.eliminatedRound = round;
        roundEliminations.push({
          playerIndex: pIdx,
          reason: eliminationReasonMessage(player.name, entry.reasonPrefix || '', player.warnings)
        });
      }
    }

    // Elimination end-of-game is evaluated only when every active player who
    // entered the round has taken their turn.
    if(roundQueue.length === 0){
      const survivors = roundParticipants.filter(idx => !players[idx].eliminated);
      if(survivors.length === 0){
        // All players who entered this round received a red card in the same
        // round: reinstate them at 1 warning for a sudden-death extra round.
        for(const idx of roundParticipants){
          players[idx].warnings = 1;
          players[idx].eliminated = false;
          players[idx].eliminatedAt = null;
          players[idx].eliminatedRound = null;
        }
        eliminationOrder -= roundEliminations.length;
        round += 1;
        suddenDeath = true;
        roundQueue = [...roundParticipants];
        roundEliminations = [];
        lastEliminationReasons = [];
      } else if(survivors.length === 1){
        gameOver = true;
        endReason = 'eliminations';
        lastEliminationReasons = roundEliminations.map(e => e.reason);
      } else {
        round += 1;
        suddenDeath = false;
        roundParticipants = survivors;
        roundQueue = [...survivors];
        lastEliminationReasons = roundEliminations.map(e => e.reason);
        roundEliminations = [];
      }
    }
  }

  const currentIndex = (!gameOver && roundQueue.length > 0) ? roundQueue[0] : null;
  const isNewRound = !gameOver && roundQueue.length === roundParticipants.length;

  return {
    players,
    usedAnswers,
    round,
    suddenDeath,
    roundQueue,
    currentIndex,
    isNewRound,
    gameOver,
    endReason,
    lastEliminationReasons,
    // Red-carded in a round that is still running: they are out only if somebody
    // survives it, so the UI must not say "pois pelistä" about them yet.
    undecidedEliminations: gameOver ? [] : roundEliminations.map(e => e.playerIndex)
  };
}

function undoLastEntry(history){
  if(history.length === 0) return [];
  return history.slice(0, -1);
}

function editLastEntry(history, updatedEntry){
  if(history.length === 0) return [];
  const last = history[history.length - 1];
  return [...history.slice(0, -1), { ...last, ...updatedEntry }];
}

function capitalize(s){
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Validate setup player names: trim whitespace, drop blanks, require at least
// two players, and reject duplicates folded by NFC and lowercase so the
// scoreboard never shows ambiguous identical names.
function validatePlayerNames(rawNames){
  const names = rawNames.map(n => n.trim()).filter(Boolean);
  if(names.length < 2){
    return { names, error: 'Kirjoita vähintään kahden pelaajan nimet.' };
  }
  const seen = new Set();
  for(const name of names){
    const key = name.normalize('NFC').toLowerCase();
    if(seen.has(key)){
      return { names, error: 'Jokaisella pelaajalla pitää olla eri nimi.' };
    }
    seen.add(key);
  }
  return { names, error: null };
}

// Classify a spoken or typed answer into the partial history entry recorded by
// recordTurn(). Matching happens at the caller so rules.js stays independent
// of matching.js.
function classifyAnswer(raw, matchedCanonical, usedAnswers){
  if(!matchedCanonical){
    return {
      outcome: 'invalid',
      raw,
      canonical: null,
      reasonPrefix: `"${raw}" ei ole tämän kategorian listalla.`
    };
  }
  if(usedAnswers.has(matchedCanonical)){
    return {
      outcome: 'duplicate',
      raw,
      canonical: null,
      reasonPrefix: `${capitalize(matchedCanonical)} on jo sanottu!`
    };
  }
  return {
    outcome: 'ok',
    raw,
    canonical: matchedCanonical,
    reasonPrefix: null
  };
}

// Decide whether a moderator correction in the pause panel should be accepted,
// rejected, or offered as an off-list override. Matching/letter helpers are
// passed in so rules.js keeps no dependency on matching.js.
function evaluateModeratorAccept(rawInput, usedAnswers, { match, normalize, hasLetters }){
  const candidate = rawInput.trim();
  if(!candidate){
    return { status: 'reject', message: 'Kirjoita ensin, mitä pelaaja sanoi.' };
  }

  const matched = match(candidate);
  if(matched){
    if(usedAnswers.has(matched)){
      return { status: 'reject', message: `${capitalize(matched)} on jo sanottu — ei voida hyväksyä.` };
    }
    return {
      status: 'accept',
      entryPatch: {
        outcome: 'ok',
        raw: candidate,
        canonical: matched,
        reasonPrefix: null,
        override: false
      },
      message: `${capitalize(matched)} merkitty oikeaksi.`
    };
  }

  const norm = normalize(candidate);
  if(!hasLetters(norm)){
    return { status: 'reject', message: 'Vastauksessa pitää olla kirjaimia.' };
  }
  if(usedAnswers.has(norm)){
    return { status: 'reject', message: `${capitalize(norm)} on jo sanottu — ei voida hyväksyä.` };
  }

  return {
    status: 'needs_override',
    pendingText: candidate,
    message: `"${candidate}" ei ole kategorian listalla. Voit hyväksyä sen silti.`
  };
}

function evaluateModeratorOverride(pendingText, usedAnswers, { normalize, hasLetters }){
  if(!pendingText){
    return { status: 'reject', message: 'Vastausta ei voi hyväksyä (tyhjä tai jo sanottu).' };
  }
  const norm = normalize(pendingText);
  if(!hasLetters(norm) || usedAnswers.has(norm)){
    return { status: 'reject', message: 'Vastausta ei voi hyväksyä (tyhjä tai jo sanottu).' };
  }
  return {
    status: 'accept',
    entryPatch: {
      outcome: 'ok',
      raw: pendingText,
      canonical: norm,
      reasonPrefix: null,
      override: true
    },
    message: `"${capitalize(norm)}" hyväksytty poikkeuksena.`
  };
}

function describeEntry(entry, playerNames){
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

function winnerHeadline(state){
  const active = state.players.filter(p => !p.eliminated);
  if(state.endReason === 'all_answered'){
    return active.length === 1
      ? `${active[0].name} voitti! Kaikki vastaukset sanottu.`
      : 'Kaikki vastaukset sanottu!';
  }
  return `${active[0].name} voitti!`;
}

// ---------- SWEAR JAR (HIDDEN RESULTS SUMMARY) ----------
// Derived purely from turn `history` with no mutable state so corrections made
// from "Korjaa viimeisiä vuoroja" recompute the jar automatically when results
// are shown again. Matching is strict whole-word lookup (no prefix, stem or
// fuzzy matching) so safe words such as "vitamiini" are never falsely fined.
const resolveNormalize = typeof normalize === 'function'
  ? normalize
  : require('./matching.js').normalize;

const SWEAR_PRICES = Object.freeze({
  // 1 mk
  hitto: 1, hiton: 1, hittoon: 1, hitot: 1,
  hemmetti: 1, hemmetin: 1, hemmettiin: 1,
  pahus: 1, pahuksen: 1,
  himputti: 1, himputin: 1,
  hitsi: 1, hitsin: 1, hitsit: 1,
  // 5 mk
  perkele: 5, perkeleen: 5, perkeleet: 5, perkeleitä: 5, perkeleesti: 5,
  saatana: 5, saatanan: 5, saatanat: 5, saatanasti: 5,
  helvetti: 5, helvetin: 5, helvettiin: 5, helvetissä: 5, helvetistä: 5, helvetisti: 5,
  paska: 5, paskan: 5, paskaa: 5, paskat: 5, paskaan: 5, paskassa: 5, paskasta: 5, paskaksi: 5,
  jumalauta: 5,
  // 10 mk
  vittu: 10, vitun: 10, vittuun: 10, vittujen: 10, vittua: 10, vitut: 10, vitussa: 10, vitusta: 10, vitusti: 10
});

const MASKED_SWEAR_FINE = 5;
const MASKED_SWEAR_RE = /^[a-zäöå]\*{2,}$/;
const SWEAR_JAR_MAX_COINS = 12;

// Finnish singular only at exactly one: "1 kirosana" vs "0 kirosanaa" / "2 kirosanaa".
function swearCountLabel(count){
  return `${count} ${count === 1 ? 'kirosana' : 'kirosanaa'}`;
}

function inspectAnswerSwears(raw){
  if(typeof raw !== 'string' || !raw.trim()) return { fine: 0, count: 0 };
  const tokens = raw.trim().split(/[\s,.;:!?()[\]"'“”’‘—–/]+/).filter(Boolean);
  let fine = 0;
  let count = 0;

  for(const token of tokens){
    // Check Chrome-style masked tokens (e.g. "p******") before normalize(),
    // because normalize() strips asterisks.
    if(MASKED_SWEAR_RE.test(token.normalize('NFC').toLowerCase())){
      fine += MASKED_SWEAR_FINE;
      count += 1;
      continue;
    }
    const norm = resolveNormalize(token);
    if(!norm) continue;
    for(const word of norm.split(/\s+/)){
      if(Object.hasOwn(SWEAR_PRICES, word)){
        fine += SWEAR_PRICES[word];
        count += 1;
      }
    }
  }

  return { fine, count };
}

function fineForAnswer(raw){
  return inspectAnswerSwears(raw).fine;
}

function deriveSwearJar(playerNames, history){
  const byPlayer = playerNames.map((name, playerIndex) => ({
    name,
    playerIndex,
    total: 0,
    swearCount: 0
  }));
  let total = 0;
  let swearCount = 0;
  let mostExpensive = null;

  for(const entry of history){
    const player = byPlayer[entry.playerIndex];
    if(!player) continue;
    const { fine, count } = inspectAnswerSwears(entry.raw);
    if(fine <= 0) continue;

    player.total += fine;
    player.swearCount += count;
    total += fine;
    swearCount += count;

    // Strict > ensures the earliest turn wins on a tie.
    if(!mostExpensive || fine > mostExpensive.fine){
      mostExpensive = {
        answer: entry.raw,
        playerName: player.name,
        playerIndex: player.playerIndex,
        fine
      };
    }
  }

  const players = byPlayer
    .filter(p => p.total > 0)
    .sort((a, b) => (b.total - a.total) || (a.playerIndex - b.playerIndex));

  const topDonors = players.length === 0
    ? []
    : players
      .filter(p => p.total === players[0].total)
      .sort((a, b) => a.playerIndex - b.playerIndex);

  const coins = total > 0 ? Math.min(SWEAR_JAR_MAX_COINS, Math.ceil(total / 5)) : 0;

  return {
    total,
    swearCount,
    coins,
    players,
    topDonors,
    mostExpensive
  };
}

function formatTopDonorsLine(topDonors){
  if(!topDonors || topDonors.length === 0) return '';
  if(topDonors.length === 1){
    return `Suurin lahjoittaja: ${topDonors[0].name} (${topDonors[0].total} mk)`;
  }
  const names = topDonors.map(p => p.name).join(', ');
  return `Suurimmat lahjoittajat: ${names} (${topDonors[0].total} mk)`;
}

function formatMostExpensiveLine(mostExpensive){
  if(!mostExpensive) return '';
  return `Kallein vastaus: "${mostExpensive.answer}" (${mostExpensive.playerName}, ${mostExpensive.fine} mk)`;
}

// No-op in the browser; a real CommonJS module in Node.
if(typeof module !== 'undefined'){
  module.exports = {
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
  };
}
