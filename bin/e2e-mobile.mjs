/**
 * Phones and tablets in Safari's engine (Playwright WebKit with iPhone and iPad profiles): there is
 * no Web Bluetooth and no keyboard there, so riding is the on-screen controls.
 *
 *   1. A new rider on an iPhone: the home page's launch button is on screen, text fields are 16px
 *      (below that iOS zooms in on focus), the rider model downloads once, and the first ride's
 *      setup points to Bluefy and to the on-screen buttons.
 *   2. Riding by touch, iPhone upright and sideways, an iPhone SE and an iPad: PEDAL (a toggle) rides,
 *      a held BRAKE slows, PEDAL again stops, and the buttons cover no HUD panel.
 *   3. The home page's phone layout, upright and sideways: launch on screen, all modes in sight,
 *      thumb-high route rows, no control under 32 px (home, rider profile, custom route).
 *   4. Without WebGL (some browsers, crawlers, Google's sign-in review) the home page still shows.
 *
 *   node bin/e2e-mobile.mjs                 (needs WebKit: node node_modules/playwright-core/cli.js install webkit)
 */
import { base, suite, chromium } from './e2e-lib.mjs';

const { check, skip, section, end } = suite('mobile');
const { webkit, devices } = await import('playwright-core');
let browser;
try { browser = await webkit.launch(); }
catch (error) {
  skip('mobile: WebKit', `not installed (${String(error.message).split('\n')[0].slice(0, 80)}): node node_modules/playwright-core/cli.js install webkit`);
  await end(); process.exit(process.exitCode ?? 0);
}
const iphone = devices['iPhone 15 Pro'], ipad = devices['iPad Pro 11'];
const onboarded = ctx => ctx.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
const watchErrors = page => { const errors = []; page.on('pageerror', e => errors.push(String(e).slice(0, 160))); return errors; };

await section('new rider on an iPhone', async () => {
  const ctx = await browser.newContext({ ...iphone }), page = await ctx.newPage(), errors = watchErrors(page), models = [];
  page.on('request', r => { if (r.url().includes('.glb')) models.push(r.url()); });
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.op-rail-row', { timeout: 30000 });
  await page.waitForTimeout(2500);
  const launch = await page.locator('.op-launch').boundingBox();
  check('iPhone: the launch button is on screen without scrolling', launch && launch.y >= 0 && launch.y + launch.height <= iphone.viewport.height, JSON.stringify(launch));
  check('iPhone: the rider model downloads once', models.length === 1, `${models.length} requests`);
  await page.locator('.op-launch').tap();
  await page.waitForSelector('[role=dialog] input[placeholder="e.g. 72"]', { timeout: 30000 });
  const small = await page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color]), select, textarea')]
    .filter(e => e.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.placeholder || e.name || e.type));
  check('iPhone: setup text fields are 16px (no zoom on focus)', !small.length, small.join(', ') || 'all 16px');
  await page.fill('[role=dialog] input[placeholder="e.g. 72"]', '70');
  await page.locator('[role=dialog] button', { hasText: /next/i }).first().tap();
  const trainer = await page.waitForSelector('.bluetooth-unavailable', { timeout: 8000 }).then(el => el.innerText(), () => '');
  check('iPhone: the trainer step offers Bluefy and the on-screen buttons', /Bluefy/.test(trainer) && /PEDAL/.test(trainer), trainer.replace(/\s+/g, ' ').slice(0, 160));
  check('iPhone: no page errors', !errors.length, errors.join(' | '));
  await ctx.close();
});

const sizes = [
  ['iPhone upright', iphone, iphone.viewport],
  ['iPhone sideways', iphone, { width: 844, height: 390 }],
  ['iPhone SE upright', iphone, { width: 375, height: 553 }],
  ['iPad', ipad, ipad.viewport],
];
for (const [label, device, viewport] of sizes) await section(`touch ride: ${label}`, async () => {
  const ctx = await browser.newContext({ ...device, viewport }); await onboarded(ctx);
  const page = await ctx.newPage(), errors = watchErrors(page);
  await page.goto(`${base}/play?map=alpine_loop&mode=free&profile=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!document.querySelector('.hud-ride-stats') && !document.querySelector('.op-loading:not(.op-loading-out)'), null, { timeout: 120000 });
  const shown = await page.waitForSelector('.touch-pedal', { timeout: 5000 }).then(() => true, () => false);
  const layout = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.touch-controls button, .hud-ride-stats, .hud-nearby, .hud-grade, .hud-minimap, .hud-help')].map(el => ({ n: el.className.split(' ')[0], r: el.getBoundingClientRect() })).filter(b => b.r.width > 0);
    const hits = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i].r, b = boxes[j].r; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) hits.push(`${boxes[i].n}×${boxes[j].n}`); }
    return { hits, off: boxes.filter(b => b.r.left < 0 || b.r.top < 0 || b.r.right > innerWidth + 1 || b.r.bottom > innerHeight + 1).map(b => b.n) };
  });
  check(`${label}: ride controls shown, on screen, covering no panel`, shown && !layout.hits.length && !layout.off.length, JSON.stringify(layout));
  const speed = () => page.$eval('.ride-stat-main .value', el => Number(el.textContent));
  await page.tap('.touch-pedal'); await page.waitForTimeout(7000);
  const riding = await speed();
  check(`${label}: tapping PEDAL rides`, riding > 5 && await page.getAttribute('.touch-pedal', 'aria-pressed') === 'true', `${riding} km/h`);
  const brake = await page.locator('.touch-brake').boundingBox();
  await page.dispatchEvent('.touch-brake', 'pointerdown', { pointerId: 3, pointerType: 'touch', isPrimary: true, clientX: brake.x + 10, clientY: brake.y + 10 });
  await page.waitForTimeout(2500);
  const braked = await speed();
  await page.dispatchEvent('.touch-brake', 'pointerup', { pointerId: 3, pointerType: 'touch', isPrimary: true });
  check(`${label}: holding BRAKE slows`, braked < riding - 3, `${riding} → ${braked} km/h`);
  await page.tap('.touch-pedal'); await page.waitForTimeout(300);
  check(`${label}: PEDAL again stops pedalling`, await page.getAttribute('.touch-pedal', 'aria-pressed') === 'false');
  check(`${label}: no page errors`, !errors.length, errors.join(' | '));
  await ctx.close();
});

// A workout on a phone: the card is its numbers and strip; its controls (skip, modes, intensity,
// stop) show once it is tapped, not a row of small buttons all ride. No heart rate: no HR row.
await section('workout card on a phone', async () => {
  const ctx = await browser.newContext({ ...iphone }); await onboarded(ctx);
  const page = await ctx.newPage(), errors = watchErrors(page);
  await page.goto(`${base}/play?map=desert_oval&mode=workout&workout=endurance-45&profile=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.hud-workout', { timeout: 120000 });
  const riding = await page.isVisible('.hud-workout footer'), hrRow = await page.$$eval('.ride-stat[data-field=hr]', els => els.length);
  await page.tap('.hud-workout header');
  const tapped = await page.waitForSelector('.hud-workout footer button', { state: 'visible', timeout: 3000 }).then(() => true, () => false);
  check('phone workout: controls hidden riding, shown on a tap; no HR row without a heart rate', !riding && tapped && hrRow === 0 && !errors.length, JSON.stringify({ riding, tapped, hrRow, errors }));
  await ctx.close();
});

// The phone layout of the home page and touch-sized controls (styles.css "Phones"): upright and
// sideways the launch stays on screen, the modes are one row, route rows and controls fit a finger.
const undersized = page => page.evaluate(() => [...document.querySelectorAll('button, a.op-pill, input:not([type=checkbox]):not([type=radio]), select, [role=tab]')]
  .filter(el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width && r.height && r.bottom > 0 && r.top < innerHeight && cs.visibility !== 'hidden' && cs.opacity !== '0' && r.height < 32 && !el.closest('.maplibregl-ctrl-attrib, .ride-save-note, .ride-history-note'); })
  .map(el => `${(el.getAttribute('aria-label') || el.textContent || el.placeholder || el.tagName).trim().slice(0, 20)} ${Math.round(el.getBoundingClientRect().height)}px`));
for (const [label, viewport] of [['upright', iphone.viewport], ['sideways', { width: 844, height: 390 }]]) await section(`phone home: ${label}`, async () => {
  const ctx = await browser.newContext({ ...iphone, viewport }); await onboarded(ctx);
  const page = await ctx.newPage();
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('.op-rail-row', { timeout: 30000 }); await page.waitForTimeout(1500);
  const home = await page.evaluate(() => {
    const launch = document.querySelector('.op-launch').getBoundingClientRect(), card = document.querySelector('.op-mode-card').getBoundingClientRect();
    const modes = [...document.querySelectorAll('.op-modes button')].map(b => b.getBoundingClientRect()), glyphs = document.querySelectorAll('.op-modes button svg.op-mode-glyph').length;
    const rows = [...document.querySelectorAll('.op-rail-row')].map(r => r.getBoundingClientRect().height);
    // Every mode in sight inside its card (none behind a swipe), each with its glyph, a thumb tall.
    const inCard = modes.every(m => m.left >= card.left - 1 && m.right <= card.right + 1), apart = modes.every((m, i) => modes.every((n, j) => i === j || Math.min(m.right, n.right) - Math.max(m.left, n.left) <= 1 || Math.min(m.bottom, n.bottom) - Math.max(m.top, n.top) <= 1));
    return { launch: launch.top >= 0 && launch.bottom <= innerHeight + 1, modes: modes.length, glyphs, inCard, apart, modeMin: Math.round(Math.min(...modes.map(m => m.height))), rowMin: Math.round(Math.min(...rows)), sideways: document.documentElement.scrollWidth - innerWidth };
  });
  check(`phone home ${label}: launch on screen, all six modes in sight with glyphs, modes and rows a thumb high, no sideways scroll`, home.launch && home.modes === 6 && home.glyphs === 6 && home.inCard && home.apart && home.modeMin >= 48 && home.rowMin >= 52 && home.sideways <= 0, JSON.stringify(home));
  const small = await undersized(page);
  check(`phone home ${label}: no control under 32 px`, !small.length, small.join(', ') || 'none');
  if (label === 'upright') for (const path of ['/profile/rider', '/?setup=route']) {
    await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    const s = await undersized(page);
    check(`phone ${path}: no control under 32 px`, !s.length, s.join(', ') || 'none');
  }
  // The profile card grows with its tab and the page scrolls: its cut corner clips whatever
  // overflows it (the Account tab's sign-in buttons were cut off that way).
  for (const tab of ['rides', 'rider', 'account']) {
    await page.goto(`${base}/profile/${tab}`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500);
    const cut = await page.evaluate(() => { const panel = document.querySelector('.profile-panel'); return panel ? panel.scrollHeight - panel.clientHeight : -1; });
    check(`phone ${label} /profile/${tab}: the card holds its whole tab`, cut >= 0 && cut <= 1, `${cut}px cut off`);
  }
  await ctx.close();
});

await section('home without WebGL', async () => {
  const blink = await (await chromium()).launch({ headless: true, args: ['--disable-webgl', '--disable-webgl2', '--disable-3d-apis'] });
  try {
    const page = await blink.newPage({ viewport: { width: 1280, height: 800 } }), errors = watchErrors(page);
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForSelector('.op-rail-row', { timeout: 30000 }).catch(() => {});
    const shown = await page.evaluate(() => ({ rows: document.querySelectorAll('.op-rail-row').length, privacy: !!document.querySelector('a[href="/privacy"]') }));
    check('no WebGL: the home page still shows its routes and privacy link', shown.rows > 0 && shown.privacy && !errors.length, JSON.stringify({ ...shown, errors }));
  } finally { await blink.close(); }
});

await browser.close();
await end();
