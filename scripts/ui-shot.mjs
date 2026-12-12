// Screenshot every screen at several viewports, both themes.
// usage: node scripts/ui-shot.mjs [outDir]
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = process.argv[2] ?? 'TEMP/shots';
const BASE = 'http://localhost:5173/';
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 1024, height: 768 },
  { name: 'phone', width: 390, height: 844 },
];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

for (const vp of VIEWPORTS) {
  for (const theme of ['paper', 'night']) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
    await page.addInitScript((t) => localStorage.setItem('indev-theme', t), theme);
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/${vp.name}-${theme}-plan.png` });

    const chip = page.locator('.qr-chip').first();
    if (await chip.count()) {
      await chip.click();
      await page.waitForTimeout(400);
      const go = page.locator('button.planner-go');
      if (await go.count()) {
        await go.click();
        await page.waitForTimeout(3500);
        await page.screenshot({ path: `${OUT}/${vp.name}-${theme}-results.png` });
      }
    }
    await page.close();
  }
}

await browser.close();
console.log('shots in', OUT);
