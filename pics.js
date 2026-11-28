// Draw the pictures the page's <head> points at:
//   preview.png           the link preview: the 2D slider as a stranger
//                         first sees it, 1200x630
//   apple-touch-icon.png  favicon.svg at 180x180, on the desk color
//   favicon.ico           favicon.svg at 32x32, wrapped as an .ico
// Rerun after changing the slider's look or favicon.svg. A qual
// (quals/pics-quals.js) draws them afresh into a scratch folder and
// fails when the committed ones differ.
//
// Run: npm run pics   (needs Chrome, and the network for the page's fonts)
//  or: node pics.js <folder>   to draw them somewhere else
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const at = (name) => path.join(__dirname, name);
// where the pictures go: the folder named on the command line, or here
const OUT = path.resolve(process.argv[2] || __dirname);
const out = (name) => path.join(OUT, name);
const SITE = 'https://tricksy.dreev.es/';
const CHROME = require('./chrome');
// Link previews are cut to 1200x630. The page is drawn one device
// pixel to the CSS pixel, and the frame is cut on whole pixels, so the
// picture is the page's own pixels with nothing resampled.
const [W, H] = [1200, 630];

(async () => {
  // (no GPU: on the GPU a pixel here and there differs by one level
  // from run to run. Drawn in software, the same page comes out the
  // same, byte for byte, about thirty-nine times in forty; the
  // pictures' qual allows for the fortieth)
  const browser = await puppeteer.launch({ executablePath: CHROME,
    headless: true, args: ['--disable-gpu'] });

  // --- preview.png: the real page, with the API answered locally by
  // "nobody has guessed", so the slider is in its untouched state
  const page = await browser.newPage();
  // (a viewport is whole CSS pixels; the frame below is cut exactly)
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  // (no motion: the untouched dot pulses, and a picture of it should
  // come out the same every time)
  await page.emulateMediaFeatures(
    [{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url === SITE) {
      return req.respond({ status: 200,
        contentType: 'text/html; charset=utf-8',
        body: fs.readFileSync(at('index.html')) });
    }
    if (url.startsWith('https://script.google.com/')) {
      return req.respond({ status: 200, contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ guesses: [] }) });
    }
    if (url.startsWith('https://fonts.g')) return req.continue();
    return req.respond({ status: 404 });
  });
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);
  // clear away what sits above and below the slider and its two
  // sentences, then frame them
  await page.addStyleTag({ content:
    '.spread,.lockrow,#state{visibility:hidden}' });
  const frame = await page.evaluate((w, h) => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const top = box('.plot').top + window.scrollY;
    const bottom = box('.read').bottom + window.scrollY;
    const mid = box('.plot').left + box('.plot').width / 2;
    return { x: Math.round(mid - w / 2),
             y: Math.round((top + bottom) / 2 - h / 2), width: w,
             height: h, tall: bottom - top };
  }, W, H);
  assert(frame.tall <= H && frame.x >= 0 && frame.y >= 0,
         'the slider fits the frame: ' + JSON.stringify(frame));
  await page.screenshot({ path: out('preview.png'), clip: {
    x: frame.x, y: frame.y, width: frame.width, height: frame.height } });
  // the desk color, read off the page for the Apple touch icon below
  const desk = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor);
  assert(/^rgb\(\d+, \d+, \d+\)$/.test(desk),
         'the page has an opaque desk color: ' + desk);
  await page.close();

  // --- the two bitmaps cut from favicon.svg
  const svg = 'data:image/svg+xml;base64,'
    + fs.readFileSync(at('favicon.svg')).toString('base64');
  const cut = async (size, background) => {
    const icon = await browser.newPage();
    await icon.setViewport({ width: size, height: size });
    await icon.setContent('<body style="margin:0;background:' + background
      + '"><img src="' + svg + '" width="' + size + '" height="' + size
      + '" style="display:block">');
    const png = await icon.screenshot({ omitBackground: true });
    await icon.close();
    return Buffer.from(png);
  };
  // (iOS paints transparency black, so its icon gets the desk color)
  fs.writeFileSync(out('apple-touch-icon.png'), await cut(180, desk));
  // An .ico is a 6-byte header, one 16-byte directory entry per image,
  // then the images; a PNG is a legal image.
  const png32 = await cut(32, 'transparent');
  const ico = Buffer.alloc(22);
  ico.writeUInt16LE(1, 2);             // type: icon
  ico.writeUInt16LE(1, 4);             // one image
  ico.writeUInt8(32, 6);               // width
  ico.writeUInt8(32, 7);               // height
  ico.writeUInt16LE(1, 10);            // color planes
  ico.writeUInt16LE(32, 12);           // bits per pixel
  ico.writeUInt32LE(png32.length, 14); // image size
  ico.writeUInt32LE(22, 18);           // image offset
  fs.writeFileSync(out('favicon.ico'), Buffer.concat([ico, png32]));

  await browser.close();
  console.log('drew preview.png, apple-touch-icon.png, favicon.ico in ' + OUT);
})().catch((err) => { console.error(err); process.exit(1); });
