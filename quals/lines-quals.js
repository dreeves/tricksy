// Results-table quals in Playwright WebKit. Install its browser once
// with `npx playwright-core install webkit`, then `npm run quals:lines`.
'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { webkit } = require('playwright-core');
const makeGas = require('./fake-gas');

const site = 'https://tricksy.dreev.es/';

// The first cell gives both the line number and the name to a reader
// using the accessibility tree. The number belongs to the position.
async function checkLines(page, names, why) {
  const body = page.locator('#tally tbody tr');
  assert.equal(await body.count(), names.length, why);
  for (const [i, name] of names.entries()) {
    const cell = body.nth(i).getByRole('cell').first();
    const nameWithNumber = new RegExp('^\\s*' + (i + 1) + '\\W*' + name + '$');
    assert.equal(await cell.and(page.getByRole('cell', { name: nameWithNumber })).count(), 1,
                 why + ': expected line ' + (i + 1) + ' for ' + name + ', got ' + await cell.ariaSnapshot());
  }
  const average = page.locator('#tally tfoot tr').getByRole('cell').first();
  assert.equal(await average.count(), 1, 'the average row is present');
  assert.equal(await average.and(page.getByRole('cell', { name: /^\s*\d/ })).count(), 0,
               'the average row is unnumbered');
}

// The actual numeral and name must both fit within the scrollport,
// stay on the same line, and leave each other room.
async function checkGutter(page, names) {
  const geometry = await page.locator('#tally .scroll').evaluate((box, names) => {
    const edge = box.getBoundingClientRect();
    return Array.from(box.querySelector('tbody').rows, (row, i) => {
      const cell = row.cells[0];
      const marker = cell.querySelector('.lineno');
      const number = marker.getBoundingClientRect();
      const before = getComputedStyle(marker, '::before');
      const digits = (before.content + marker.innerText).match(/\d+/g);
      const visible = marker.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        && before.visibility === 'visible' && Number(before.opacity) > 0;
      const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => n.textContent === names[i] ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
      }).nextNode();
      const range = document.createRange();
      range.selectNodeContents(text);
      const name = range.getBoundingClientRect();
      return { name: names[i], digits, visible, inside: edge.left <= number.left && name.right <= edge.right,
               separate: number.width > 0 && number.right <= name.left && name.width > 0,
               alongside: number.bottom > name.top && number.top < name.bottom };
    });
  }, names);
  for (const [i, row] of geometry.entries()) {
    assert.deepEqual(row.digits, [String(i + 1)], 'visible line number for ' + row.name);
    assert.ok(row.visible && row.inside && row.separate && row.alongside,
              'the line number stays visible beside its name: ' + JSON.stringify(row));
  }
}

async function run(browser) {
  // Replicata: nine guesses with tied scores arrive in reverse name
  // order. A returning guesser opens the results on a phone, sorts by
  // name, then receives a tenth guess that sorts ahead of the nine.
  // Expectata: ties are numbered individually. Each sort and the live
  // insertion renumber the visible rows. The average stays unnumbered.
  const names = ['Jo', 'Ida', 'Hal', 'Gia', 'Flo', 'Eve', 'Dee', 'Cy', 'Bea'];
  const gas = makeGas();
  const seed = (snym, i = 0) => {
    const dvid = randomUUID();
    const [apai, bpai] = [[60, 80], [20, 40]][i % 2];
    const guess = { dvid, snym, apai, bpai, dvtz: 'UTC',
                    hush: Buffer.alloc(384).toString('base64') };
    const result = gas.doPost({ postData: { contents: JSON.stringify(guess) } });
    assert.equal(JSON.parse(result.body).error, undefined, 'seed guess for ' + snym);
    return dvid;
  };
  const [own] = names.map(seed);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((id) => localStorage.setItem('tricksy-dvid', id), own);
  await page.route('**/*', (r) => { errors.push(r.request().url()); return r.abort(); });
  await page.route(site, (r) => r.fulfill({ path: path.resolve(__dirname, '../index.html') }));
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://script.google.com/macros/**', (r) => r.fulfill({
    contentType: 'application/json', headers: cors, body: gas.doGet({ parameter: {} }).body,
  }));
  await page.route('https://docs.google.com/spreadsheets/**', (r) => r.fulfill({
    contentType: 'text/csv', headers: cors,
    body: '"count dvid"\n"' + (gas.__ss.sheets.guesses.getLastRow() - 1) + '"',
  }));
  await page.goto(site);
  await page.locator('#tally tbody tr').last().waitFor();
  await checkLines(page, names, 'tied guesses in arrival order');
  await page.locator('#tally thead th').first().getByRole('button').click();
  const byName = names.slice().reverse();
  await checkLines(page, byName, 'sorted by name');
  seed('Ada');
  await page.locator('#tally tbody tr').nth(9).waitFor();
  const updated = ['Ada', ...byName];
  await checkLines(page, updated, 'a new first guess shifts every line');
  const table = page.locator('#tally');
  await table.screenshot({ path: path.join(__dirname, 'screenshots/results-phone.png') });
  await page.locator('#tally .scroll').evaluate((box) => { box.scrollLeft = box.scrollWidth; });
  await checkGutter(page, updated);
  await page.setViewportSize({ width: 1200, height: 900 });
  await checkGutter(page, updated);
  await table.screenshot({ path: path.join(__dirname, 'screenshots/results-desktop.png') });
  assert.deepEqual(errors, [], 'no unexpected requests or page errors');
  await page.close();
}

(async () => {
  const browser = await webkit.launch();
  try { await run(browser); } finally { await browser.close(); }
  console.log('lines-quals: ties, sorting, live insertion, average and phone scrolling passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
