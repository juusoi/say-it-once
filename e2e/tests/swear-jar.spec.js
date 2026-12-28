import { expect, test } from '@playwright/test';
import {
  advanceHandoff,
  gotoApp,
  startGame,
  submitTypedAnswer,
  trackPageErrors
} from '../helpers/app.js';

test('keeps the jar hidden during play and reveals the bowl and stats only on the results screen', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  // R1 Anna: fined answer (15 mk) must leak nothing during handoff or next turn.
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'vittu perkele');
  await expect(page.locator('#swear-jar')).toBeHidden();
  const handoffText = await page.locator('#game-screen').innerText();
  expect(handoffText).not.toMatch(/kirosanapurkki|\bmk\b|kirosana/i);

  await advanceHandoff(page);
  const turnText = await page.locator('body').innerText();
  expect(turnText).not.toMatch(/kirosanapurkki|\bmk\b|kirosana/i);

  // R1 Mikko: clean answer
  await submitTypedAnswer(page, 'helsinki');

  // R2 Anna: second fined answer (1 mk, red card -> 16 mk total -> 4 coins)
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'hitto');
  await expect(page.locator('#swear-jar')).toBeHidden();

  // R2 Mikko: clean answer -> Mikko wins
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');

  await expect(page.locator('#winner-screen')).toBeVisible();
  const jar = page.locator('#swear-jar');
  await expect(jar).toBeVisible();
  await expect(jar.locator('.jar-coin.visible')).toHaveCount(4);
  await expect(page.locator('#swear-jar-heading')).toHaveText('Kirosanapurkki: 16 mk');
  await expect(page.locator('#swear-jar-count')).toHaveText('Kirosanoja: 3 kirosanaa');
  const playerRows = page.locator('#swear-jar-players li');
  await expect(playerRows).toHaveCount(1);
  await expect(playerRows.nth(0)).toHaveText('Anna: 16 mk');
  await expect(page.locator('#swear-jar-top-donor')).toHaveText('Suurin lahjoittaja: Anna (16 mk)');
  await expect(page.locator('#swear-jar-most-expensive')).toHaveText('Kallein vastaus: "vittu perkele" (Anna, 15 mk)');

  // Returning for a new game clears and hides the jar again.
  await page.getByRole('button', { name: 'Uusi peli' }).click();
  await expect(page.locator('#setup-screen')).toBeVisible();
  await expect(jar).toBeHidden();
  await expect(jar.locator('.jar-coin.visible')).toHaveCount(0);
  expect(getErrors()).toEqual([]);
});

test('renders no jar block after a clean game', async ({ page }) => {
  const getErrors = trackPageErrors(page);
  await gotoApp(page);
  await startGame(page, ['Anna', 'Mikko'], { categoryName: 'Suomen kaupungit' });

  await advanceHandoff(page);
  await submitTypedAnswer(page, 'helsinki');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'vitamiini');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'turku');
  await advanceHandoff(page);
  await submitTypedAnswer(page, 'salaatti');

  await expect(page.locator('#winner-screen')).toBeVisible();
  await expect(page.locator('#swear-jar')).toBeHidden();
  await expect(page.locator('#swear-jar .jar-coin.visible')).toHaveCount(0);
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toMatch(/kirosanapurkki/i);
  expect(getErrors()).toEqual([]);
});
