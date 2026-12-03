// Quals for saving a guess in Playwright WebKit, the engine of Safari
// and of nearly every browser on an iPhone: the REAL index.html at its
// real address, with the API answered by the REAL apps-script/Code.gs
// on the fake spreadsheet (fake-gas.js). No request leaves the machine.
//
// The page quals make their saves in Chrome. These are here because a
// save hushes the email with the browser's own crypto, which is not the
// same code in every browser: the email field first shipped (2026-11-29)
// unable to hush a blank email in WebKit, so nobody on Safari could save
// a guess without giving one.
//
// Run: node quals/save-quals.js
// (needs WebKit, once: npx playwright-core install webkit)
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { webkit } = require('playwright-core');
const makeGas = require('./fake-gas');
const { unhush } = require('../unhush');

const SITE = 'https://tricksy.dreev.es/';
// The page is served with a throwaway public key in place of dreev's
// (HUSHKEY), and nothing else changed, so that the quals can read what
// it hushes.
const { publicKey, privateKey } =
  crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
const PRIV = privateKey.export({ type: 'pkcs8', format: 'pem' });
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const served = html.replace(/const HUSHKEY="[^"]*";/, () => 'const HUSHKEY="'
  + publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  + '";');
assert.notEqual(served, html, 'index.html declares const HUSHKEY="..."');

async function phone(browser, losses = []) {
  const gas = makeGas();
  const context = await browser.newContext(
    { viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await context.newPage();
  const strays = [];
  const posts = [];
  page.on('pageerror', (e) => strays.push('page error: ' + e.message));
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('**/*', (r) => {
    strays.push(r.request().method() + ' ' + r.request().url());
    return r.abort();
  });
  await page.route(SITE, (r) => r.fulfill(
    { contentType: 'text/html', body: served }));
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill(
    { contentType: 'text/css', body: '' }));
  await page.route('https://script.google.com/macros/**', (r) => {
    let reply;
    if (r.request().method() === 'POST') {
      const contents = r.request().postData();
      posts.push(contents);
      const lost = losses[posts.length - 1];
      if (lost === 'request') return r.abort('failed');
      reply = gas.doPost({ postData: { contents } });
      if (lost === 'reply') return r.abort('failed');
    } else {
      reply = gas.doGet({ parameter: {} });
    }
    return r.fulfill({ contentType: reply.mime, headers: cors,
                       body: reply.body });
  });
  await page.route('https://docs.google.com/spreadsheets/**', (r) => r.fulfill({
    contentType: 'text/csv', headers: cors,
    body: '"count dvid"\n"' + (gas.__ss.sheets.guesses.getLastRow() - 1) + '"',
  }));
  await page.goto(SITE);
  return { page, gas, posts, strays, context };
}

async function submit(page, name, email) {
  const { width, height } = await page.locator('#pad').boundingBox();
  await page.locator('#pad').click(
    { position: { x: width * 0.72, y: height * 0.62 } });
  await page.locator('#snym').pressSequentially(name);
  await page.locator('#email').pressSequentially(email);
  await page.locator('#lock').click();
}

// Replicata: a stranger opens the page on a phone, aims the dot, types
//   the name Trixie, types the email given here (or, when it is empty,
//   leaves the field blank), and presses Submit.
// Expectata: the guess is recorded, by exactly one POST, and the answer
//   is revealed. unhush.js, given the private key, reads the email back
//   out of the recorded guess exactly as typed, or as empty if the
//   field was left blank.
async function save(browser, email, what) {
  const { page, gas, posts, strays, context } = await phone(browser);
  await submit(page, 'Trixie', email);
  // (the page ends at one or the other)
  await page.locator('#reveal:visible, #fail:visible').waitFor();
  assert.equal(await page.locator('#why').textContent(), '',
               what + ': the save does not fail');
  assert.equal(posts.length, 1, what + ': exactly one POST');
  assert.deepEqual(JSON.parse(gas.doGet({ parameter: {} }).body).guesses
    .map((g) => [g.snym, unhush(g.hush, PRIV)]), [['Trixie', email]],
                   what + ': the guess is recorded, and unhush.js reads its'
                     + ' email');
  assert.deepEqual(strays, [],
                   what + ': no unexpected requests or page errors');
  await context.close();
  console.log('  ok: ' + what);
}

// Replicata: a visitor named A leaves the email blank. Either their POST
//   never arrives or Code.gs records the guess and its reply is lost.
//   In the longer outage both the first reply and the retry are lost.
// Expectata: the page resends the original guess once on its own. If both
//   attempts fail, the answer stays hidden until a manual retry succeeds.
//   A double activation of Retry starts only one save. Every path leads
//   to the normal reveal with a single correctly recorded guess.
async function recover(browser, losses) {
  const { page, gas, posts, strays, context } = await phone(browser, losses);
  const what = 'losing ' + losses.join(' then ');
  await submit(page, 'A', '');
  const settled = page.locator('#reveal:visible, #fail:visible');
  await settled.waitFor();
  if (losses.length === 2) {
    assert.equal(posts.length, 2, what + ': two attempts before asking for help');
    assert.equal(await page.locator('#reveal').isVisible(), false,
                 what + ': no answer before confirmation');
    const retry = page.locator('#retry');
    assert.ok(await retry.isVisible() && await retry.isEnabled(),
              what + ': the visitor can retry');
    // Two activations in quick succession, as when someone taps twice.
    await retry.evaluate((button) => { button.click(); button.click(); });
    await page.locator('#reveal:visible').waitFor();
  }
  assert.ok(await page.locator('#reveal').isVisible(),
            what + ': the save recovers; got ' + await page.locator('#why').textContent());
  assert.ok(await page.locator('#tally tbody tr[aria-current="true"]').isVisible(),
            what + ': the tally shows the visitor’s row');
  assert.deepEqual(posts, Array(losses.length + 1).fill(posts[0]),
                   what + ': each attempt sends the original POST body');
  const rows = JSON.parse(gas.doGet({ parameter: {} }).body).guesses;
  assert.deepEqual(rows.map(g => [g.snym, g.apai, g.bpai, unhush(g.hush, PRIV)]),
                   [['A', 72, 38, '']], what + ': the sheet has the original guess once');
  assert.deepEqual(strays, [], what + ': no unexpected requests or page errors');
  await context.close();
  console.log('  ok: ' + what);
}

(async () => {
  const browser = await webkit.launch();
  try {
    await save(browser, '', 'a blank email');
    await save(browser, 'trixie@example.org', 'an email');
    // (254 characters, the longest there can be: see page-quals.js)
    await save(browser, 'a'.repeat(64) + '@' + 'b'.repeat(63) + '.'
               + 'c'.repeat(63) + '.' + 'd'.repeat(61), 'the longest email');
    await recover(browser, ['request']);
    await recover(browser, ['reply']);
    await recover(browser, ['reply', 'request']);
  } finally { await browser.close(); }
  console.log('save-quals: saves in WebKit passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
