import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const baseURL = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:4320';
assert(['localhost','127.0.0.1'].includes(new URL(baseURL).hostname));
const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
assert(email && password, 'Use only a disposable smoke-test account.');
const readFile = (await import('node:fs/promises')).readFile;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true
});
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const fail = [];
    page.on('pageerror', err => fail.push(err.message));
    await page.goto(new URL('/workspace', baseURL).toString());
    await page.waitForURL(url => url.pathname === '/login');
    assert.equal(await page.getByRole('heading', { name: 'Tickets' }).count(), 0, 'Private inbox must not show signed out.');
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    const [login] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/auth/login') && r.request().method() === 'POST'),
      page.getByRole('button', { name: /Sign in/ }).click()
    ]);
    assert(login.ok(), 'Browser login failed');
    await page.waitForURL(url => url.pathname === '/workspace');
    await page.getByRole('heading', { name: 'Tickets' }).waitFor();
    const tour = page.getByRole('dialog');
    await expect(tour).toBeVisible();
    await tour.getByRole('button', { name: /Next step/ }).click();
    await expect(tour.getByRole('heading', { name: /Separate evidence/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tour).toHaveCount(0);
    await page.goto(new URL('/login', baseURL).toString());
    await page.waitForURL(url => url.pathname === '/workspace');
    await page.getByRole('heading', { name: 'Tickets' }).waitFor();
    const inbox = page.waitForResponse(r => /\/api\/tickets(?:\?|$)/.test(r.url()) && r.ok());
    const refresh = page.waitForResponse(r => r.url().includes('/api/auth/refresh') && r.ok());
    await Promise.all([inbox, refresh, page.reload()]);
    if (process.env.SMOKE_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SMOKE_SCREENSHOT_DIR}/inbox-${width}.png`, fullPage: true });
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, `Horizontal overflow at ${width}px: ${overflow}`);
    {
      await page.getByRole('button', { name: 'Try example' }).click();
      await page.getByRole('button', { name: /Generate scope draft/ }).click();
      await page.getByRole('textbox', { name: 'Acceptance criteria', exact: true }).fill('Skipping feedback must not stop cancellation.');
      const option = page.locator('.option.selected');
      await option.getByLabel('Includes').fill('Optional survey after cancellation.');
      await option.getByLabel('Effort').fill('1–2 engineering days');
      await page.getByRole('button', { name: 'Save revision' }).click();
      const approve = page.getByRole('button', { name: /Review approval/ });
      await expect(approve).toBeEnabled();
      await approve.focus();
      assert.equal(await approve.evaluate(el => document.activeElement === el), true);
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Approve scope', exact: true }).click();
      const downloaded = page.waitForEvent('download');
      await page.getByRole('button', { name: /Download Markdown/ }).click();
      assert.match(await readFile(await (await downloaded).path(), 'utf8'), /Skipping feedback must not stop cancellation/);
      const reviewOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(reviewOverflow <= 1, `Review horizontal overflow at ${width}px: ${reviewOverflow}`);
      if (process.env.SMOKE_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SMOKE_SCREENSHOT_DIR}/review-${width}.png`, fullPage: true });
      if (width === 1440 && process.env.SMOKE_CHECKOUT) {
        await page.getByText('Delivery workbench',{exact:true}).click();
        await page.getByLabel('Absolute checkout path').fill(process.env.SMOKE_CHECKOUT);
        await page.getByRole('button',{name:'Verify and pin checkout'}).click();
        await expect(page.getByText('Repository mapping pinned locally.',{exact:true})).toBeVisible();
        await page.getByLabel('Evidence of acceptance').fill('Fixture customer accepted the selected estimate.');
        await page.getByRole('button',{name:/Record acceptance for/}).click();
        await expect(page.getByText(/Client acceptance recorded as operator-attested/)).toBeVisible();
        await page.getByLabel('Unified patch').fill('diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n');
        await page.getByRole('button',{name:'Prepare patch for review'}).click();
        await page.getByRole('button',{name:'Review local build approval'}).click();
        await expect(page.getByRole('dialog').getByText(/Patch digest/)).toBeVisible();
        await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
        await expect(page.getByText('Awaiting build approval',{exact:true})).toBeVisible();
        await page.getByRole('button',{name:'Review local build approval'}).click();
        await page.getByRole('dialog').getByRole('button',{name:'Approve local build',exact:true}).click();
        await expect(page.getByText('Candidate ready locally',{exact:true})).toBeVisible();
        await page.getByText('Review feedback and closeout',{exact:true}).click();
        await page.getByLabel('Review feedback',{exact:true}).fill('Clarify the label before release.');
        await page.getByLabel('Evidence',{exact:true}).fill('Synthetic client note.');
        await page.getByRole('button',{name:'Record feedback',exact:true}).click();
        await expect(page.getByText('Feedback classified and saved locally.',{exact:true})).toBeVisible();
        console.log('PASS: client acceptance, exact local build approval, candidate diff, and local review feedback.');
      }
      await page.getByRole('button', { name: /New ticket/ }).click();
      const isWhatsApp = width === 390;
      await page.getByRole('button', { name: isWhatsApp ? 'Paste WhatsApp' : 'Paste email', exact: true }).click();
      await page.getByLabel('Ticket title').fill('Fixture email evidence');
      await page.getByRole('textbox', {name:'Project',exact:true}).fill('Sample App');
      await page.getByRole('textbox', {name:isWhatsApp?'WhatsApp messages':'Email message or thread',exact:true}).fill('Client requested a revised optional survey.');
      const silentWav = Buffer.alloc(44 + 1600);
      silentWav.write('RIFF',0); silentWav.writeUInt32LE(silentWav.length-8,4); silentWav.write('WAVEfmt ',8); silentWav.writeUInt32LE(16,16);
      silentWav.writeUInt16LE(1,20); silentWav.writeUInt16LE(1,22); silentWav.writeUInt32LE(8000,24); silentWav.writeUInt32LE(16000,28);
      silentWav.writeUInt16LE(2,32); silentWav.writeUInt16LE(16,34); silentWav.write('data',36); silentWav.writeUInt32LE(1600,40);
      await page.locator('input[type=file]').setInputFiles([
        {name:'reviewed.txt',mimeType:'text/plain',buffer:Buffer.from('Customer wants an optional Skip action.')},
        {name:'unread.wav',mimeType:'audio/wav',buffer:silentWav}
      ]);
      const row=page.locator('.attachments-list li').filter({hasText:'reviewed.txt'}).first();
      await row.getByRole('button', {name:'Read attachment'}).click();
      await row.getByText('Review extracted text').click();
      await row.getByRole('button', {name:'Insert into request for editing'}).click();
      await row.getByRole('textbox', {name:/Description, transcript excerpt/}).fill('Optional Skip verified from reviewed.txt');
      await row.getByRole('checkbox').check();
      const audio = page.locator('.attachments-list li').filter({hasText:'unread.wav'});
      await audio.getByRole('button',{name:'Read attachment'}).click();
      await expect(audio.getByText(/No text was extracted/)).toBeVisible();
      await page.getByRole('button', {name:/Capture ticket/}).click();
      await expect(page.getByRole('heading', {name:'Fixture email evidence'})).toBeVisible();
      await expect(page.getByText(isWhatsApp?'Source: WhatsApp paste':'Source: Email paste',{exact:true})).toBeVisible();
      await expect(page.getByText('Optional Skip verified from reviewed.txt',{exact:true})).toBeVisible();
      await expect(page.getByText('unread.wav',{exact:true})).toBeVisible();
      console.log('PASS: pasted message, text review, audio fallback and unread evidence preserved separately.');
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      assert.equal(new URL(page.url()).pathname, '/workspace');
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Confirm sign out', exact: true }).click();
      await page.waitForURL(url => url.pathname === '/login');
      await page.locator('input[type=email]').waitFor();
      console.log('PASS: create sample, review evidence, save selected scope, approve, download, logout.');
    }
    assert.deepEqual(fail, [], 'No uncaught browser errors');
    console.log(`PASS: ${width}px, sign-in, reload with refresh, no page overflow.`);
    await page.close();
  }
} finally {
  await browser.close();
}
