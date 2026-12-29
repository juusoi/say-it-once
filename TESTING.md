# Testing

The matching logic has unit tests; everything else is checked by hand. That split is
deliberate: the pure functions are where a real bug hides, and the riskiest component of the
game (Finnish speech recognition) can't be meaningfully automated at all.

## Automated

No framework, no dependencies, no `package.json`:

```sh
node --test test/*.test.js
```

Note the glob. `node --test test/` **fails** — Node resolves the directory as a module.

- `test/matching.test.js` — `normalize` (including NFC folding), `hasLetters`, `levenshtein`,
  `stemOf`, `matchAnswer` (including pinned loose short-stem cases), `pickBestAlternative` and
  `validateCategories` (every mistake in hand-written category JSON that would card a player
  unfairly). The
  load-bearing case is the sweep over all 72 cities in the form a Finnish speaker actually
  says, guarded by a second test that the corpus still matches the city list, so adding a city
  can't silently skip the sweep.
- `test/rules.test.js` — the warning-to-card decision, Finnish labels, end-of-round ranking,
  and pure history-replay round engine: `cardForWarnings` (warning 2 is the red card),
  `warningCountLabel` (singular only at 1), `warningMessage`, `answerCountLabel`,
  `eliminationReasonMessage`, `rankPlayers`, `deriveGameState` (full-round completion,
  sudden-death extra rounds, `isNewRound`), `undoLastEntry`, `editLastEntry`, `capitalize`,
  `validatePlayerNames`, `classifyAnswer`, `evaluateModeratorAccept`,
  `evaluateModeratorOverride`, `describeEntry` and `winnerHeadline`.
- `test/version.test.js` — the app version is a `MAJOR.MINOR.PATCH` string with no leading
  zeroes, matching the format the footer shows and the version documented in `README.md` and
  `TESTING.md`.
- `test/categories.test.js` — structural validation of the shipped data: unique lowercase
  canonicals, string `forms`, no form colliding with another answer's canonical, no
  `CITY_ALIASES` key missing from `CITY_LIST`.

### Acceptance E2E tests (Playwright)

An isolated Playwright suite lives under `e2e/` so the app root stays zero-dependency and the
published container image stays free of test dependencies (`.containerignore` excludes `e2e/`).

In GitHub Actions, `.github/workflows/e2e.yml` runs this suite automatically on every pull
request (`on: pull_request`) against the built Caddy container, surfacing results as a
non-blocking PR check — it never runs on `main` after merge (do not add `e2e` to required
status checks or call it from `release.yml`).

To run locally:

```sh
cd e2e
npm ci
npx playwright install chromium
npm test
```

By default `e2e/playwright.config.mjs` serves the repo root on `http://127.0.0.1:4173` using
`python3 -m http.server`. To run the exact same acceptance suite against the built Caddy
container (exercising production CSP headers):

```sh
podman run --rm -d --name sio-e2e -p 8080:8080 ghcr.io/juusoi/say-it-once:latest
cd e2e && BASE_URL=http://127.0.0.1:8080 npm test
podman rm -f sio-e2e
```

- `e2e/tests/gameplay.spec.js` — direct `file://` load, setup validation, category tile
  selection, matching tiers, warning/card escalation, full-round completion, sudden death,
  winner screen/rematch, and category exhaustion.
- `e2e/tests/timers-and-pause.spec.js` — unskippable 5 s handoff, hidden-answers invariant,
  20 s LED countdown and urgent state, pause/resume time preservation, multi-step undo and
  rewind cap, moderator edits/overrides, reopening a finished game, and quit confirmation.
- `e2e/tests/speech-and-ux.spec.js` — unsupported browser fallback, mocked Web Speech API
  (`pickBestAlternative`, error persistence, late `turnId` guard), Spacebar push-to-talk
  (including async `stop()` re-press), mute persistence, and `Enter` / safe focus UX.

## Linting

Also no dependencies — Biome is a single pinned binary, so there is still no `package.json`,
no lockfile and no `node_modules`:

```sh
npx --yes @biomejs/biome@2.5.13 ci --error-on-warnings .
```

**Lint only, no formatter.** Enforcing Biome's formatter would rewrite most of the codebase and
expand `css/styles.css` to several times its length, for no defect caught. `biome.jsonc` says
why, and says why three rules are disabled — read it before turning any of them back on, because
two of the three protect behaviour the smoke test below checks.

Buttons are wired via `addEventListener` in `js/game.js`, so `noUnusedVariables` is enabled
there as well; still avoid blind `biome lint --write` without reviewing the diff.

`actionlint` lints the workflow files and shellchecks their embedded `run:` scripts. It has
already earned its place here once, catching a `grep -q … && exit 1` that would have failed
CI on its own success path.

CI runs all of the above on every pull request, plus `node --check` on each script, an image
build (which runs `caddy validate`), and a check that the container serves every file with
the expected headers.

## Running it

Three ways, and **they are not equivalent** — test whichever one you actually tell people to
use:

```sh
# 1. Straight from disk. This is the intended local workflow.
open -a "Google Chrome" index.html

# 2. Over localhost. Needed if Chrome refuses mic permission on a file:// origin.
python3 -m http.server 8000
# then http://localhost:8000

# 3. The actual published artefact, headers and all.
podman run --rm -p 8080:8080 ghcr.io/juusoi/say-it-once:latest
# then http://localhost:8080
```

Option 3 is the only one that exercises the CSP and the security headers. Do it before
shipping anything that touches `deploy/Caddyfile`: a header that silently disables the
microphone looks exactly like a broken microphone.

The split into `css/` and `js/` keeps option 1 working: classic `<script src>` and `<link>`
tags have no CORS restriction on `file://`. Only ES modules and `fetch()` are blocked there,
which is exactly why the code avoids both. **If you ever change how the JS is loaded, re-test
from `file://` specifically** — this failure mode does not appear over localhost. A quick
non-interactive check that all five scripts ran is that the category dropdown is populated:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless \
  --virtual-time-budget=3000 --dump-dom "file://$PWD/index.html" | grep 'category-tile'
```

## Smoke test

Ten minutes, covers every path a party actually hits. Two players is enough; the second one
existing is what makes turn advance and elimination observable.

### 1. Setup screen

- Page loads with the *Sano se sana!* studio marquee, two empty numbered player rows, and the
  category tile grid populated (*Suomen kaupungit* / *72 vastausta*).
- **Console is clean.** A 404 on `css/styles.css` or `js/*.js` means the split broke; the page
  will still render, just unstyled and inert.
- In a browser without speech support (Firefox), the warning banner appears **on this screen**,
  before starting a game — not only after.
- Category tiles select cleanly with both mouse click and arrow keys (`aria-checked="true"`).
- *"+ Lisää pelaaja"* adds a row; the `✕` removes the row it belongs to, not a different one.
  Pressing **Enter** moves to the next player input, adds a new row from the last non-empty
  input, or starts the game from an empty trailing row when at least two players are named.
- Starting with fewer than two named players, or with duplicate player names (case-insensitive),
  is refused with a message above *Aloita peli*.
- The footer shows *Versio 0.4.0* (the `APP_VERSION` in `js/version.js`), and it stays visible on
  every screen — setup, game and winner.

### 2. The three answer paths — the core of the game

Start a game with players **A** and **B**, then type answers rather than speaking them (the
text input isolates game logic from STT noise; speech gets tested separately in step 4).

| Input | Expected | Watch for |
|---|---|---|
| `helsinki` | Accepted, turn passes to B | Message **stays visible**, green light + chime |
| `helsinki` again | Duplicate → warning 1 🟨 | Message **stays visible**, yellow light + tone |
| `qwertyuiop` | Invalid → warning 1 🟨 | Message **stays visible** |
| `helsingissä` | Accepted — hand-written form | Consonant gradation, k → g |
| `porvoossa` | Accepted — stem match | No hand-written forms exist for Porvoo |
| `mäntässä` | Accepted — stem match | Gradation again, tt → t |
| `salaatti` | Invalid → warning 🟨 | Shares the stem `sal` with *salo*, but `aatti` is not a case ending |
| `poro` | Invalid → warning 🟨 | Was accepted as *pori* before the fuzzy threshold was tightened |

"Stays visible" means for the whole 5-second handoff screen. Feedback was once set and wiped in
the same tick, so **every** message was invisible; if a message flashes and vanishes, that
regression is back. The opposite matters just as much: when the next turn starts, the message and
the word in it must be **gone**.

### 3. Cards, escalation, elimination, winner

- Each warning fills one chip on that player's scoreboard row, and the row's text count goes
  from *0 varoitusta* to *1 varoitus*.
- The first warning is a yellow card 🟨; the second is a red card 🟥 and eliminates the player.
- A red-carded row dims to muted text (not a washed-out low-contrast row) and its count is
  replaced by *Punainen kortti* until the round ends. Once the round finishes and the player is
  officially out, they move out of the active round list into a separate *Roskis* section
  underneath showing *Pois pelistä* (most recently eliminated first).
- Turn order skips eliminated players on subsequent rounds.
- **Full-round completion:** in a 2- or 3-player game, if an earlier player in the round gets a
  red card, the remaining active players still get their turn before the round ends.
- **All-red sudden death:** if every active player in a round gets a red card in that same
  round, none of them are eliminated yet — no message or scoreboard row says *pois pelistä*
  at any point in that round, and a *Jatkokierros* begins with those players at 1
  warning each until at least one player survives a round.
- Last player standing at the end of a round triggers the winner screen **and stops the timer**;
  *Uusi peli* returns to setup with no stale feedback message left over.
- In a 2-player game, the winner screen states the decisive red-card reason (e.g.
  `Mikko: Aika loppui! Punainen kortti — pois pelistä.`) just as >2-player rounds do.
- The winner screen displays the golden trophy emblem and lists the category results in
  finishing order (winner first, then eliminated players in reverse elimination order) with each
  player's accepted answers.

### 4. Pre-turn transition, 20 s timer, pause & rewind

- Before every turn, the **5-second transition screen** counts down to 0 (no skip button) with
  the 5-segment LED bar, showing the next player's name, round indicator, yellow/red cards on
  the scoreboard (and, of the answered words, **only** the one just said), plus a *Kierros N alkaa!*
  banner at the start of each round (or *Kaikki saivat punaisen kortin — jatkokierros alkaa!* on sudden death).
- When the transition finishes, the active turn starts with a **20 s** countdown and 20-segment
  LED bar; the timer, remaining LEDs, and monitor frame turn urgent amber-red for the last 5 seconds.
- Let it reach 0 without answering: feedback reads *Aika loppui! Keltainen kortti.*, the
  yellow card signal and tone fire, and the game moves to the 5-second transition for the next player.
- Time out the **same** player twice (or time out once and give them one bad answer): the second
  warning is a red card and eliminates them (at the end of the round if another player survives).
- Press the mic, then let the timer expire while *Kuuntelen…* is showing: the mic button stops
  pulsing and the mic is released, and a late recognition result does **not** score — the
  timeout is the only warning.
- **Pause / resume:** tap *Tauko* (or press **Escape** outside text inputs) during either the
  5 s transition or the 20 s active turn. The timer freezes, the mic stops, Spacebar push-to-talk
  is blocked, and `#pause-panel` opens. Tap *Jatka peliä* (or press **Escape** again) to resume
  from the exact remaining time.
- **Word counter:** the game header displays a subtle count pill (e.g. *4 sanaa sanottu*) next to
  *Kierros N* without ever revealing any previously answered words.
- **Undo & edit from pause:** from `#pause-panel` (or *Korjaa viimeisiä vuoroja* on the winner
  screen), test *Peru vuoro* (repeatable across turns up to 2 rounds), *Merkitse oikeaksi*
  (auto-match + duplicate check, plus *Hyväksy silti* moderator override for words outside the
  category list), and *Merkitse vääräksi*. Confirm warnings, cards, `usedAnswers`, and turn
  order recompute accurately.
- **Quit:** *Lopeta peli* in the pause panel opens an inline confirmation (*Vahvista lopetus* /
  *Peruuta*, or **Escape** to cancel). Cancelling stays paused; confirming returns to setup with
  the player names still filled in. It is hidden when the pause panel is opened from the results
  screen, and reappears if turns are rewound to reopen the game.

### 5. Sound and light

Each of the three events shows a labelled light on the handoff screen and plays a distinct tone.
Audio unlocks automatically when starting a game (*Aloita peli*), as well as on the first mic
press or submitted answer.

- Correct answer → green check SVG badge, label *Oikein*, pleasant two-note chime.
- Yellow warning (invalid, duplicate **or** timeout) → yellow card SVG badge, label *Keltainen kortti*,
  short warning tone.
- Red card → red card SVG badge, label *Punainen kortti*, distinct lower descending tone.
- Mic on / off → short ascending chirp when listening starts, short descending chirp when
  listening ends without an answer tone.
- Mute toggle (*Äänet* / *Mykistetty* in the game header) silences all Web Audio tones while
  keeping visual SVG signals and labels active.
- With audio unavailable (e.g. block it via devtools), the light still shows and nothing throws.

### 6. Speech

Can't be automated — it needs a real microphone, a real voice, and Google's recognition
service. Test it by hand, in Chrome, with the actual Finnish words people will say:

- Press the mic: the button switches clearly from *Mikrofoni pois* to pulsing
  *Mikrofoni päällä*. Say a city, confirm it's accepted.
- **Press the mic again while listening** to toggle it off; nothing should throw and the button
  returns to *Mikrofoni pois*.
- **Hold Spacebar** on the game screen to activate the mic, speak, and release Spacebar to
  finalize recognition. Release and immediately hold it again: the mic reopens by itself. Verify Spacebar still types normal spaces inside `#manual-input`.
- **Deny microphone permission** and press the mic. You should get *"Mikrofonin käyttö on estetty…"* —
  a specific reason that **persists**, not the generic "I didn't hear you" that used to be
  overwritten by the hint reset a moment later. It resets when the next turn starts.
- Go offline and try: expect the network-specific message.
- Say something wrong on purpose and check the rejection quotes what was heard, so players can
  tell a genuine mistake from a mis-hearing.

### 7. Admin screen

- **The entry button is absent** on a plain load, and appears when you add `#admin` to the URL.
  Clearing the fragment hides it again without a reload.
- Opens pre-filled with the live categories as formatted JSON.
- Malformed JSON → parse error shown inline, changes not applied.
- Structurally wrong JSON (category with no `answers`, answer with no `canonical`, an uppercase or
  duplicated word) → the specific validation message, changes not applied.
- Valid edit → category appears in the dropdown and is playable.
- **Reload the page — the edit is gone.** That's current expected behaviour, not a bug. See
  [ROADMAP.md](ROADMAP.md), which puts fixing it first.

### 8. Input handling and injection

- Type an answer and press **Enter** — it submits without touching the OK button.
- Add players named `Ma"tti` and `<img src=x onerror=alert(1)>`. Both must render as literal
  text in the setup row and the scoreboard, with no alert and no broken input field.

## What deserves automation, and what doesn't

Done, and it paid for itself immediately: the stem rule would have been a guess without the
72-city sweep, and pinning `poro` → `pori` before tightening the threshold is what made the
trade visible in the diff rather than discovered later in a game.

Deliberately **not** worth automating right now:

- Real-microphone Finnish speech recognition. Non-deterministic, network-dependent, needs real
  audio. Exploratory testing with real voices in a real room is the only thing that tells you
  anything true — and it's how you'll find the actual problems, like which Finnish city names
  Google reliably mangles.

Browser flows, timers, pause/rewind, and mocked speech recognition *are* automated in `e2e/`
using accessibility-first locators (`getByRole`, `getByLabel`) and Playwright's fake clock, so
restyles do not break them.

The seam this needed turned out to be cheaper than expected. An earlier version of this file
assumed a `window.X` export and said to "pick ugly"; instead the pure functions moved to their
own file, `js/matching.js`, ending in a `typeof module` guard. That is a no-op in the browser,
a real CommonJS export in Node, one extra classic `<script>` tag, and no tooling — so the
zero-dependency, double-click-to-play property survived intact.

## Before you push

- `node --test test/*.test.js` passes.
- `npx --yes @biomejs/biome@2.5.13 ci --error-on-warnings .` is clean.
- Run the smoke test above from `file://`, in Chrome.
- Check the console is clean.
- If you touched `deploy/Caddyfile`, `Containerfile` or anything under `.github/`, run the
  smoke test against the container too (option 3 above) and press the microphone — that is the
  only way a header regression shows up.
- Confirm `git status` is empty and the diff is what you meant to change.

Merging to `main` publishes a new image, and the server picks it up within about five minutes.
See [deploy/README.md](deploy/README.md).
