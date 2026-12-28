import { expect, test } from '@playwright/test';
import {
  advanceHandoff,
  gotoApp,
  scoreboardRow,
  startGame,
  submitTypedAnswer,
  trackPageErrors
} from '../helpers/app.js';
import {
  disableSpeechRecognition,
  installMockSpeechRecognition
} from '../helpers/speech-mock.js';

test('shows unsupported banner, disables mic, and focuses text input without speech recognition', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await disableSpeechRecognition(page);
  await gotoApp(page);

  await expect(page.locator('#unsupported-warning')).toBeVisible();
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await advanceHandoff(page);

  await expect(page.locator('#mic-btn')).toBeDisabled();
  await expect(page.getByLabel('Kirjoita vastaus')).toBeFocused();
  expect(getErrors()).toEqual([]);
});

test('toggles mic, picks best speech alternative, and preserves speech error until next turn', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await installMockSpeechRecognition(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await advanceHandoff(page);

  const micBtn = page.locator('#mic-btn');
  await micBtn.click();
  await expect(micBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mic-state')).toHaveText('Mikrofoni päällä');

  // Toggle off cleanly
  await micBtn.click();
  await expect(micBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mic-state')).toHaveText('Mikrofoni pois');

  // Start again and deliver alternatives where only the second is valid
  await micBtn.click();
  await page.evaluate(() => window.__mockSpeech.emitResult(['väärä sana', 'helsingissä']));
  await expect(page.locator('#feedback')).toHaveText('Helsinki hyväksytty.');

  // Next turn: trigger not-allowed error and verify it survives onend, then clears next turn
  await advanceHandoff(page);
  await micBtn.click();
  await page.evaluate(() => window.__mockSpeech.emitError('not-allowed'));
  await expect(page.locator('#mic-hint')).toHaveText('Mikrofonin käyttö on estetty — salli se selaimen asetuksista.');

  await submitTypedAnswer(page, 'turku');
  await advanceHandoff(page);
  await expect(page.locator('#mic-hint')).toHaveText('Paina nappia tai pidä välilyöntiä pohjassa puhuessasi');
  await expect(page.locator('#mic-hint kbd.keycap')).toHaveText('välilyöntiä');
  expect(getErrors()).toEqual([]);
});

test('supports Spacebar push-to-talk, pre-hold, typing guard, and rapid re-press during async stop', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await installMockSpeechRecognition(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // Pre-hold Space during handoff -> mic opens automatically when turn begins
  await page.keyboard.down('Space');
  await advanceHandoff(page);
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'false');

  // Space inside manual input must not activate mic
  const manualInput = page.getByLabel('Kirjoita vastaus');
  await manualInput.focus();
  await manualInput.type('uusi kaupunki');
  await expect(manualInput).toHaveValue('uusi kaupunki');
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'false');

  // Blur input, then test rapid release + re-press during async stop() -> queuedListen reopens mic
  await page.locator('#game-screen').focus();
  await page.evaluate(() => { window.__mockSpeech.deferStop = true; });
  const countBefore = await page.evaluate(() => window.__mockSpeech.instances.length);

  await page.keyboard.down('Space');
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(page.locator('#mic-btn')).toHaveClass(/\bprocessing\b/);
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mic-state')).toHaveText('Tunnistetaan…');
  await expect(page.locator('#mic-hint')).toHaveText('Hetki, tunnistan puhetta…');
  await page.keyboard.down('Space');
  await expect(page.locator('#mic-hint')).toHaveText('Hetki, mikrofoni avautuu uudelleen…');
  await page.evaluate(() => window.__mockSpeech.flushStop());

  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mic-btn')).not.toHaveClass(/\bprocessing\b/);
  const countAfter = await page.evaluate(() => window.__mockSpeech.instances.length);
  expect(countAfter).toBe(countBefore + 2);
  await page.keyboard.up('Space');
  await expect(page.locator('#mic-btn')).toHaveClass(/\bprocessing\b/);
  await page.evaluate(() => window.__mockSpeech.flushStop());
  await expect(page.locator('#mic-btn')).not.toHaveClass(/\bprocessing\b/);
  await expect(page.locator('#mic-state')).toHaveText('Mikrofoni pois');
  expect(getErrors()).toEqual([]);
});

test('ignores late SpeechRecognition results arriving after a turn timeout', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await installMockSpeechRecognition(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await advanceHandoff(page);

  await page.locator('#mic-btn').click();
  await expect(page.locator('#mic-btn')).toHaveAttribute('aria-pressed', 'true');

  // Let turn time out while mic is open
  await page.clock.runFor(20000);
  await expect(page.locator('#feedback')).toHaveText('Aika loppui! Keltainen kortti.');
  await expect(scoreboardRow(page, 'Anna')).toContainText('1 varoitus');

  // Late result from the timed-out recognizer must be detached AND ignored by turnId guard
  const { detached } = await page.evaluate(() => window.__mockSpeech.emitLateResult(0, ['helsinki']));
  expect(detached).toBe(true);
  await expect(page.locator('#feedback')).toHaveText('Aika loppui! Keltainen kortti.');
  await expect(scoreboardRow(page, 'Anna')).toContainText('1 varoitus');
  expect(getErrors()).toEqual([]);
});

test('toggles audio mute while keeping visual signals active and persists mute across rematch', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await installMockSpeechRecognition(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  const muteBtn = page.locator('#mute-btn');
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mute-label')).toHaveText('Äänet');

  await muteBtn.click();
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mute-label')).toHaveText('Mykistetty');

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await expect(page.locator('#signal-label')).toHaveText('Oikein');
  await expect(page.locator('#feedback')).toHaveText('Helsinki hyväksytty.');

  // Finish game, start rematch -> mute stays active
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');
  await expect(page.locator('#winner-screen')).toBeVisible();

  await page.getByRole('button', { name: 'Uusi peli' }).click();
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mute-label')).toHaveText('Mykistetty');
  expect(getErrors()).toEqual([]);
});

test('handles Enter flow on setup player rows and focuses game-screen instead of manual input', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await installMockSpeechRecognition(page);
  await gotoApp(page);

  const inputs = page.getByPlaceholder('Pelaajan nimi');
  await inputs.nth(0).fill('Anna');
  await inputs.nth(0).press('Enter');
  await expect(inputs.nth(1)).toBeFocused();

  await inputs.nth(1).fill('Mikko');
  await inputs.nth(1).press('Enter');
  await expect(inputs).toHaveCount(3);
  await expect(inputs.nth(2)).toBeFocused();

  await inputs.nth(2).press('Enter');
  await expect(page.locator('#transition-stage')).toBeVisible();
  const focusedId = await page.evaluate(() => document.activeElement?.id);
  expect(focusedId).toBe('game-screen');
  expect(getErrors()).toEqual([]);
});

test('unlocks Web Audio on game start, plays studio cues, and silences all tones when muted', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await page.addInitScript(() => {
    const audioLog = { created: 0, oscCount: 0 };
    class FakeAudioParam{
      setValueAtTime(){ return this; }
      linearRampToValueAtTime(){ return this; }
      exponentialRampToValueAtTime(){ return this; }
    }
    class FakeNode{
      connect(dest){ return dest; }
    }
    class FakeOscillator extends FakeNode{
      constructor(){
        super();
        this.type = 'sine';
        this.frequency = new FakeAudioParam();
      }
      start(){ audioLog.oscCount += 1; }
      stop(){}
    }
    class FakeGain extends FakeNode{
      constructor(){
        super();
        this.gain = new FakeAudioParam();
      }
    }
    class FakeFilter extends FakeNode{
      constructor(){
        super();
        this.type = 'lowpass';
        this.frequency = new FakeAudioParam();
        this.Q = new FakeAudioParam();
      }
    }
    class FakeAudioContext{
      constructor(){
        audioLog.created += 1;
        this.state = 'running';
        this.currentTime = 0;
        this.destination = new FakeNode();
      }
      resume(){ this.state = 'running'; return Promise.resolve(); }
      createOscillator(){ return new FakeOscillator(); }
      createGain(){ return new FakeGain(); }
      createBiquadFilter(){ return new FakeFilter(); }
    }
    window.__audioLog = audioLog;
    window.AudioContext = FakeAudioContext;
    window.webkitAudioContext = FakeAudioContext;
  });

  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  const afterStart = await page.evaluate(() => ({ ...window.__audioLog }));
  expect(afterStart.created).toBeGreaterThanOrEqual(1);

  // Handoff 3-2-1 ticks + turn-open cue
  await advanceHandoff(page);
  const afterHandoff = await page.evaluate(() => ({ ...window.__audioLog }));
  expect(afterHandoff.oscCount).toBeGreaterThan(afterStart.oscCount);

  // Enter urgent last 5 seconds -> urgent tick
  await page.clock.runFor(16000);
  const afterUrgent = await page.evaluate(() => ({ ...window.__audioLog }));
  expect(afterUrgent.oscCount).toBeGreaterThan(afterHandoff.oscCount);

  // Accepted answer -> ok chime
  await submitTypedAnswer(page, 'helsinki');
  const afterOk = await page.evaluate(() => ({ ...window.__audioLog }));
  expect(afterOk.oscCount).toBeGreaterThan(afterUrgent.oscCount);

  // Mute and verify zero additional oscillators fire across handoff, invalid answers, and finish
  await page.locator('#mute-btn').click();
  const afterMute = await page.evaluate(() => ({ ...window.__audioLog }));

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');
  await expect(page.locator('#winner-screen')).toBeVisible();

  const afterMutedGame = await page.evaluate(() => ({ ...window.__audioLog }));
  expect(afterMutedGame.oscCount).toBe(afterMute.oscCount);
  expect(getErrors()).toEqual([]);
});
