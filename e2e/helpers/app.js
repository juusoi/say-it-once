import { expect } from '@playwright/test';

export function trackPageErrors(page){
  const errors = [];
  page.on('console', (msg) => {
    if(msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    errors.push(String(err));
  });
  return () => errors;
}

export async function gotoApp(page, { installClock = true, hash = '' } = {}){
  // Install fake clock before navigation so Date.now() and setInterval share one timeline.
  if(installClock) await page.clock.install();
  await page.goto('/' + hash);
}

export async function startGame(page, playerNames, { categoryName } = {}){
  if(categoryName){
    await page.getByRole('radio', { name: new RegExp(categoryName, 'i') }).click();
  }
  const addBtn = page.getByRole('button', { name: 'Lisää pelaaja' });
  while(await page.getByPlaceholder('Pelaajan nimi').count() < playerNames.length){
    await addBtn.click();
  }
  for(let i = 0; i < playerNames.length; i++){
    await page.getByPlaceholder('Pelaajan nimi').nth(i).fill(playerNames[i]);
  }
  await page.getByRole('button', { name: 'Aloita peli' }).click();
  await expect(page.locator('#transition-stage')).toBeVisible();
}

export async function advanceHandoff(page){
  await page.clock.runFor(5000);
  await expect(page.locator('#turn-stage')).toBeVisible();
}

export async function submitTypedAnswer(page, text){
  const input = page.getByLabel('Kirjoita vastaus');
  await input.fill(text);
  await input.press('Enter');
}

export function scoreboardRow(page, playerName){
  return page.locator('#scoreboard .player-card', {
    has: page.locator('.p-name', { hasText: new RegExp('^' + escapeRegExp(playerName) + '$') })
  });
}

export function eliminatedRow(page, playerName){
  return page.locator('#eliminated-scoreboard .player-card', {
    has: page.locator('.p-name', { hasText: new RegExp('^' + escapeRegExp(playerName) + '$') })
  });
}

function escapeRegExp(str){
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
