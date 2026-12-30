import { expect, test } from '@playwright/test';
import {
  advanceHandoff,
  gotoApp,
  scoreboardRow,
  startGame,
  submitTypedAnswer,
  trackPageErrors
} from '../helpers/app.js';

test('enforces unskippable 5 s handoff and hides previously answered words during active turns', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // No skip button during handoff
  await expect(page.locator('#transition-stage')).toBeVisible();
  await expect(page.getByRole('button', { name: /ohita|skip/i })).toHaveCount(0);
  await expect(page.locator('#transition-timer')).toHaveText('5 s');
  await page.clock.runFor(4000);
  await expect(page.locator('#transition-timer')).toHaveText('1 s');
  await page.clock.runFor(1000);
  await expect(page.locator('#turn-stage')).toBeVisible();

  // Answer 'helsinki'; next handoff shows ONLY the word just heard, at the top of the transition card
  await submitTypedAnswer(page, 'helsinki');
  await expect(page.locator('#feedback')).toHaveText('Helsinki hyväksytty.');
  await expect(page.locator('#last-turn')).toBeVisible();
  const lastTurnAbovePlayer = await page.evaluate(() => {
    const lastTurn = document.getElementById('last-turn').getBoundingClientRect();
    const playerName = document.getElementById('transition-player-name').getBoundingClientRect();
    return lastTurn.bottom <= playerName.top;
  });
  expect(lastTurnAbovePlayer).toBe(true);

  // Once Mikko's turn begins, answered word is completely gone from visible page text
  await advanceHandoff(page);
  await expect(page.locator('#last-turn')).toBeHidden();
  const visibleText = await page.locator('body').innerText();
  expect(visibleText).not.toMatch(/helsinki/i);
  const containsLastTurn = await page.evaluate(() => (
    document.getElementById('turn-stage').contains(document.getElementById('last-turn'))
  ));
  expect(containsLastTurn).toBe(false);

  // Answer 'turku'; verify next turn hides both 'helsinki' and 'turku'
  await submitTypedAnswer(page, 'turku');
  await expect(page.locator('#feedback')).toHaveText('Turku hyväksytty.');
  await advanceHandoff(page);
  const nextVisibleText = await page.locator('body').innerText();
  expect(nextVisibleText).not.toMatch(/helsinki|turku/i);

  expect(getErrors()).toEqual([]);
});

test('counts down 20 s LED turn meter, activates urgent state at 5 s, and times out into a warning', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await advanceHandoff(page);

  await expect(page.locator('#timer')).toHaveText('20 s');
  await expect(page.locator('#turn-meter .led-seg.lit')).toHaveCount(20);
  await expect(page.locator('#turn-stage')).not.toHaveClass(/urgent/);

  await page.clock.runFor(15000);
  await expect(page.locator('#timer')).toHaveText('5 s');
  await expect(page.locator('#timer')).toHaveClass(/urgent/);
  await expect(page.locator('#turn-stage')).toHaveClass(/urgent/);
  await expect(page.locator('#turn-meter .led-seg.lit')).toHaveCount(5);
  await expect(page.locator('#turn-meter .led-seg.lit.urgent')).toHaveCount(5);

  await page.clock.runFor(5000);
  await expect(page.locator('#transition-stage')).toBeVisible();
  await expect(page.locator('#signal-label')).toHaveText('Keltainen kortti');
  await expect(page.locator('#feedback')).toHaveText('Aika loppui! Keltainen kortti.');
  await expect(scoreboardRow(page, 'Anna')).toContainText('1 varoitus');
  expect(getErrors()).toEqual([]);
});

test('freezes and resumes exact remaining time across both handoff and turn pauses', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // Pause 2 s into handoff (3 s remaining)
  await page.clock.runFor(2000);
  await expect(page.locator('#transition-timer')).toHaveText('3 s');
  await page.getByRole('button', { name: 'Tauko' }).click();
  await expect(page.locator('#pause-panel')).toBeVisible();

  await page.clock.runFor(10000);
  await expect(page.locator('#pause-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Jatka peliä' }).click();
  await expect(page.locator('#transition-timer')).toHaveText('3 s');
  await page.clock.runFor(2900);
  await expect(page.locator('#transition-stage')).toBeVisible();
  await page.clock.runFor(100);
  await expect(page.locator('#turn-stage')).toBeVisible();

  // Pause 8 s into active turn (12 s remaining)
  await page.clock.runFor(8000);
  await expect(page.locator('#timer')).toHaveText('12 s');
  await page.getByRole('button', { name: 'Tauko' }).click();
  await expect(page.locator('#pause-panel')).toBeVisible();

  await page.clock.runFor(10000);
  await expect(page.locator('#pause-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Jatka peliä' }).click();
  await expect(page.locator('#timer')).toHaveText('12 s');
  await page.clock.runFor(11900);
  await expect(page.locator('#turn-stage')).toBeVisible();
  await page.clock.runFor(100);
  await expect(page.locator('#feedback')).toHaveText('Aika loppui! Keltainen kortti.');
  expect(getErrors()).toEqual([]);
});

test('undoes multiple turns across round boundaries and enforces the two-round rewind cap', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // 2 players -> cap is 2 * 2 = 4 rewinds per pause
  const turns = ['helsinki', 'turku', 'oulu', 'väärä1', 'tampere'];
  for(const word of turns){
    await advanceHandoff(page);
    await submitTypedAnswer(page, word);
  }

  await page.getByRole('button', { name: 'Tauko' }).click();
  const undoBtn = page.getByRole('button', { name: 'Peru vuoro' });
  await expect(page.locator('#used-words-counter')).toHaveText('4 sanaa sanottu');

  await undoBtn.click(); // undo tampere
  await expect(page.locator('#used-words-counter')).toHaveText('3 sanaa sanottu');
  await undoBtn.click(); // undo väärä1 (Mikko's warning removed)
  await expect(page.locator('#used-words-counter')).toHaveText('3 sanaa sanottu');
  await expect(scoreboardRow(page, 'Mikko')).toContainText('0 varoitusta');
  await undoBtn.click(); // undo oulu
  await expect(page.locator('#used-words-counter')).toHaveText('2 sanaa sanottu');
  await undoBtn.click(); // undo turku (turku freed)
  await expect(page.locator('#used-words-counter')).toHaveText('1 sana sanottu');

  await expect(undoBtn).toBeDisabled();
  await expect(page.locator('#pause-rewind-note')).toHaveText('Enempää vuoroja ei voi perua tällä tauolla.');

  await page.getByRole('button', { name: 'Jatka peliä' }).click();
  await advanceHandoff(page);
  await expect(page.locator('#current-player-name')).toHaveText('Mikko');
  await submitTypedAnswer(page, 'turku');
  await expect(page.locator('#feedback')).toHaveText('Turku hyväksytty.');
  expect(getErrors()).toEqual([]);
});

test('supports moderator right/wrong flips and off-list override with stale-override clearing', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // Anna says 'helsinki', Mikko says invalid word
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'outosana');

  await page.getByRole('button', { name: 'Tauko' }).click();
  const answerInput = page.getByLabel('Hyväksyttävä vastaus');
  const markOkBtn = page.getByRole('button', { name: 'Merkitse oikeaksi' });
  const overrideBtn = page.getByRole('button', { name: 'Hyväksy silti' });

  // Duplicate rejected
  await answerInput.fill('helsingissä');
  await markOkBtn.click();
  await expect(page.locator('#pause-entry-message')).toHaveText('Helsinki on jo sanottu — ei voida hyväksyä.');

  // Off-list triggers override; editing input clears pending override
  await answerInput.fill('Ahvenanmaa');
  await markOkBtn.click();
  await expect(overrideBtn).toBeVisible();
  await answerInput.fill('Ahvenanmaa!');
  await expect(overrideBtn).toBeHidden();

  // Accept off-list override
  await answerInput.fill('Ahvenanmaa');
  await markOkBtn.click();
  await expect(overrideBtn).toBeVisible();
  await overrideBtn.click();
  await expect(page.locator('#pause-entry-message')).toHaveText('"Ahvenanmaa" hyväksytty poikkeuksena.');
  await expect(scoreboardRow(page, 'Mikko')).toContainText('0 varoitusta');

  // Flip accepted turn back to wrong
  await page.getByRole('button', { name: 'Merkitse vääräksi' }).click();
  await expect(page.locator('#pause-entry-message')).toHaveText('Vuoro merkitty vääräksi.');
  await expect(scoreboardRow(page, 'Mikko')).toContainText('1 varoitus');

  // Flip wrong turn to valid listed match ('Turussa' -> 'Turku')
  await answerInput.fill('Turussa');
  await markOkBtn.click();
  await expect(page.locator('#pause-entry-message')).toHaveText('Turku merkitty oikeaksi.');
  await expect(scoreboardRow(page, 'Mikko')).toContainText('0 varoitusta');

  expect(getErrors()).toEqual([]);
});

test('reopens a finished game from winner screen and reveals Quit button after rewinding', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');

  await expect(page.locator('#winner-screen')).toBeVisible();
  await page.getByRole('button', { name: 'Korjaa viimeisiä vuoroja' }).click();
  await expect(page.locator('#pause-panel')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lopeta peli' })).toBeHidden();

  await page.getByRole('button', { name: 'Peru vuoro' }).click();
  await expect(page.getByRole('button', { name: 'Lopeta peli' })).toBeVisible();
  await page.getByRole('button', { name: 'Jatka peliä' }).click();
  await expect(page.locator('#transition-stage')).toBeVisible();
  await expect(page.locator('#transition-player-name')).toHaveText('Mikko');
  expect(getErrors()).toEqual([]);
});

test('confirms quit from pause and keeps player names on setup', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await page.getByRole('button', { name: 'Tauko' }).click();

  const quitBtn = page.getByRole('button', { name: 'Lopeta peli' });
  const quitConfirm = page.locator('#quit-confirm');
  await expect(quitConfirm).toBeHidden();

  await quitBtn.click();
  await expect(quitConfirm).toBeVisible();
  await expect(quitConfirm).toContainText('Lopetetaanko peli? Tätä peliä ei voi enää jatkaa.');
  await expect(quitBtn).toBeHidden();
  await expect(page.locator('#pause-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Peruuta' }).click();
  await expect(quitConfirm).toBeHidden();
  await expect(quitBtn).toBeVisible();
  await expect(page.locator('#pause-panel')).toBeVisible();

  await quitBtn.click();
  await expect(quitConfirm).toBeVisible();
  await page.getByRole('button', { name: 'Vahvista lopetus' }).click();
  await expect(page.locator('#setup-screen')).toBeVisible();
  await expect(page.getByPlaceholder('Pelaajan nimi').nth(0)).toHaveValue('Anna');
  await expect(page.getByPlaceholder('Pelaajan nimi').nth(1)).toHaveValue('Mikko');
  expect(getErrors()).toEqual([]);
});

test('supports Escape to pause, cancel quit confirmation, and resume without hijacking text inputs', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // During handoff, Escape pauses
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-panel')).toBeVisible();

  // With inline quit confirmation open, Escape dismisses it while staying paused
  await page.getByRole('button', { name: 'Lopeta peli' }).click();
  await expect(page.locator('#quit-confirm')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#quit-confirm')).toBeHidden();
  await expect(page.locator('#pause-panel')).toBeVisible();

  // Pressing Escape again resumes handoff
  await page.keyboard.press('Escape');
  await expect(page.locator('#transition-stage')).toBeVisible();

  // Advance to active turn: Escape inside text input does not pause
  await advanceHandoff(page);
  const manualInput = page.getByLabel('Kirjoita vastaus');
  await manualInput.focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#turn-stage')).toBeVisible();

  // After leaving text input, Escape pauses and resumes active turn
  await page.locator('#game-screen').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#turn-stage')).toBeVisible();

  expect(getErrors()).toEqual([]);
});
