import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  advanceHandoff,
  eliminatedRow,
  gotoApp,
  scoreboardRow,
  startGame,
  submitTypedAnswer,
  trackPageErrors
} from '../helpers/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexFileURL = pathToFileURL(path.resolve(__dirname, '../../index.html')).href;

test('loads directly over file:// with category tiles and version footer', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await page.goto(indexFileURL);

  await expect(page.getByRole('heading', { name: 'Sano se sana!' })).toBeVisible();
  const tiles = page.getByRole('radio');
  await expect(tiles).toHaveCount(2);
  await expect(tiles.nth(0)).toContainText('Suomen kaupungit');
  await expect(tiles.nth(0)).toContainText('72 vastausta');
  await expect(tiles.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(tiles.nth(1)).toContainText('Pohjoismaat');
  await expect(tiles.nth(1)).toContainText('5 vastausta');
  await expect(page.locator('#version-line')).toHaveText('Versio 0.4.1');
  expect(getErrors()).toEqual([]);
});

test('validates setup inputs and supports mouse and arrow-key category selection', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page, { installClock: false });

  const alert = page.locator('#setup-error');
  const startBtn = page.getByRole('button', { name: 'Aloita peli' });
  const inputs = page.getByPlaceholder('Pelaajan nimi');

  await startBtn.click();
  await expect(alert).toHaveText('Kirjoita vähintään kahden pelaajan nimet.');

  await inputs.nth(0).fill('Anna');
  await inputs.nth(1).fill('   ');
  await startBtn.click();
  await expect(alert).toHaveText('Kirjoita vähintään kahden pelaajan nimet.');

  await inputs.nth(1).fill('anna');
  await startBtn.click();
  await expect(alert).toHaveText('Jokaisella pelaajalla pitää olla eri nimi.');

  const citiesTile = page.getByRole('radio', { name: /Suomen kaupungit/i });
  const nordicTile = page.getByRole('radio', { name: /Pohjoismaat/i });
  await nordicTile.click();
  await expect(nordicTile).toHaveAttribute('aria-checked', 'true');
  await expect(citiesTile).toHaveAttribute('aria-checked', 'false');

  await nordicTile.press('ArrowLeft');
  await expect(citiesTile).toHaveAttribute('aria-checked', 'true');
  await citiesTile.press('ArrowRight');
  await expect(nordicTile).toHaveAttribute('aria-checked', 'true');

  expect(getErrors()).toEqual([]);
});

test('accepts canonical, listed form, and stem-matched inflections and rejects invalid/duplicate answers', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  // Use three players and spread rejections so every bad answer stays a yellow card.
  await startGame(page, ['Anna', 'Mikko', 'Liisa'], { categoryName: 'Suomen kaupungit' });

  await expect(page.locator('#used-words-counter')).toHaveText('0 sanaa sanottu');

  const cases = [
    ['helsinki', 'Oikein', 'Helsinki hyväksytty.', 'verdict-ok', '1 sana sanottu'],
    ['helsingissä', 'Keltainen kortti', 'Helsinki on jo sanottu! Keltainen kortti.', 'verdict-warn', '1 sana sanottu'],
    ['porvoossa', 'Oikein', 'Porvoo hyväksytty.', 'verdict-ok', '2 sanaa sanottu'],
    ['mäntässä', 'Oikein', 'Mänttä hyväksytty.', 'verdict-ok', '3 sanaa sanottu'],
    ['turku', 'Oikein', 'Turku hyväksytty.', 'verdict-ok', '4 sanaa sanottu'],
    ['salaatti', 'Keltainen kortti', '"salaatti" ei ole tämän kategorian listalla. Keltainen kortti.', 'verdict-warn', '4 sanaa sanottu'],
    ['poro', 'Keltainen kortti', '"poro" ei ole tämän kategorian listalla. Keltainen kortti.', 'verdict-warn', '4 sanaa sanottu']
  ];

  for(const [word, signalLabel, feedback, verdictClass, expectedCounter] of cases){
    await advanceHandoff(page);
    await submitTypedAnswer(page, word);
    await expect(page.locator('#transition-stage')).toBeVisible();
    await expect(page.locator('#signal-label')).toHaveText(signalLabel);
    await expect(page.locator('#feedback')).toHaveText(feedback);
    await expect(page.locator('#last-turn')).toHaveClass(new RegExp('\\b' + verdictClass + '\\b'));
    await expect(page.locator('#used-words-counter')).toHaveText(expectedCounter);
  }

  expect(getErrors()).toEqual([]);
});

test('completes the full round after a red card and skips eliminated players in later rounds', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko', 'Liisa'], { categoryName: 'Suomen kaupungit' });

  // Round 1: Anna gets yellow, Mikko ok, Liisa ok
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');
  await expect(scoreboardRow(page, 'Anna')).toContainText('1 varoitus');

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');

  // Round 2: Anna gets red card, but Mikko and Liisa must still finish round 2
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');
  await expect(page.locator('#last-turn')).toHaveClass(/\bverdict-red\b/);
  await expect(scoreboardRow(page, 'Anna')).toContainText('Punainen kortti');
  await expect(scoreboardRow(page, 'Anna')).not.toContainText('Pois pelistä');
  await expect(page.locator('#eliminated-section')).toBeHidden();
  await expect(page.locator('#feedback')).not.toContainText('pois pelistä');

  await expect(page.locator('#transition-player-name')).toHaveText('Mikko');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'oulu');

  await expect(page.locator('#transition-player-name')).toHaveText('Liisa');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'tampere');

  // Round 3: Anna is officially out, dropped from the active round list into Roskis, and skipped
  await expect(page.locator('#new-round-banner')).toHaveText('Kierros 3 alkaa!');
  await expect(page.locator('#round-dropped-notice')).toBeVisible();
  await expect(page.locator('#round-dropped-notice')).toHaveText('Anna putosi pelistä.');
  await expect(page.locator('#scoreboard .player-card')).toHaveCount(2);
  await expect(scoreboardRow(page, 'Anna')).toHaveCount(0);
  await expect(page.locator('#eliminated-section')).toBeVisible();
  await expect(page.locator('#eliminated-heading')).toHaveText('Roskis');
  await expect(page.locator('#eliminated-heading svg.eliminated-icon')).toHaveCount(1);
  await expect(eliminatedRow(page, 'Anna')).toContainText('Pois pelistä');
  await expect(eliminatedRow(page, 'Anna')).toContainText('Putosi kierroksella 2');
  await expect(page.locator('#transition-player-name')).toHaveText('Mikko');

  // Rewinding the final turn of round 2 reopens the round and moves Anna back into the active list
  await page.getByRole('button', { name: 'Tauko' }).click();
  await page.getByRole('button', { name: 'Peru vuoro' }).click();
  await expect(page.locator('#eliminated-section')).toBeHidden();
  await expect(page.locator('#scoreboard .player-card')).toHaveCount(3);
  await expect(scoreboardRow(page, 'Anna')).toContainText('Punainen kortti');
  await expect(scoreboardRow(page, 'Anna')).not.toContainText('Putosi kierroksella');

  expect(getErrors()).toEqual([]);
});

test('reinstates all players into a sudden-death extra round when everyone gets a red card', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // Round 1: both yellow
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');

  // Round 2: both red -> sudden death instead of elimination
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä3');
  await expect(scoreboardRow(page, 'Anna')).toContainText('Punainen kortti');
  await expect(scoreboardRow(page, 'Anna')).not.toContainText('Pois pelistä');

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä4');

  await expect(page.locator('#round-indicator')).toHaveText('Kierros 3 · Jatkokierros');
  await expect(page.locator('#new-round-banner')).toHaveText('Kaikki saivat punaisen kortin — jatkokierros alkaa!');
  await expect(page.locator('#round-dropped-notice')).toBeHidden();
  await expect(page.locator('#eliminated-section')).toBeHidden();
  await expect(scoreboardRow(page, 'Anna')).toContainText('1 varoitus');
  await expect(scoreboardRow(page, 'Mikko')).toContainText('1 varoitus');

  // Round 3: Anna survives, Mikko fails -> Anna wins
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä5');

  await expect(page.locator('#winner-screen')).toBeVisible();
  await expect(page.locator('#winner-text')).toHaveText('Anna voitti!');
  expect(getErrors()).toEqual([]);
});

test('shows ranked results and decisive red-card reason, and resets cleanly on rematch', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // R1: Anna ok, Mikko yellow
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä1');

  // R2: Anna ok, Mikko red -> game over
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turussa');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'väärä2');

  await expect(page.locator('#winner-screen')).toBeVisible();
  await expect(page.locator('#winner-screen canvas#winner-celebration')).toHaveCount(1);
  await expect(page.locator('#winner-text')).toHaveText('Anna voitti!');
  await expect(page.locator('#winner-reason')).toHaveText('Mikko: "väärä2" ei ole tämän kategorian listalla. Punainen kortti — pois pelistä.');

  const resultCards = page.locator('#results-list .result-card');
  await expect(resultCards).toHaveCount(2);
  await expect(resultCards.nth(0)).toContainText('1. Anna');
  await expect(resultCards.nth(0)).toContainText('2 vastausta');
  await expect(resultCards.nth(0)).toContainText('Helsinki, Turku');
  await expect(resultCards.nth(0)).not.toContainText('Putosi kierroksella');
  await expect(resultCards.nth(1)).toContainText('2. Mikko');
  await expect(resultCards.nth(1)).toContainText('0 vastausta');
  await expect(resultCards.nth(1)).toContainText('Putosi kierroksella 2');

  await page.getByRole('button', { name: 'Uusi peli' }).click();
  await expect(page.locator('#setup-screen')).toBeVisible();
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });
  await expect(page.locator('#last-turn')).toBeHidden();
  await expect(page.locator('#last-turn')).not.toHaveClass(/\bverdict-(ok|warn|red)\b/);
  await expect(page.locator('#used-words-counter')).toHaveText('0 sanaa sanottu');
  expect(getErrors()).toEqual([]);
});

test('ends immediately when all category answers are exhausted', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Pohjoismaat' });

  for(const country of ['suomi', 'ruotsi', 'norja', 'tanska', 'islanti']){
    await advanceHandoff(page);
    await submitTypedAnswer(page, country);
  }

  await expect(page.locator('#winner-screen')).toBeVisible();
  await expect(page.locator('#winner-text')).toHaveText('Kaikki vastaukset sanottu!');
  await expect(page.locator('#results-list')).toContainText('Suomi');
  await expect(page.locator('#results-list')).toContainText('Islanti');
  expect(getErrors()).toEqual([]);
});
