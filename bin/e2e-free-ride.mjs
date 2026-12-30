/** Free ride end-to-end check in a real browser.
 *
 *   node bin/e2e-free-ride.mjs          (or all suites: bun run e2e)
 *
 * Needs a running server (OPENPACK_URL, default http://localhost:3000). Steps:
 *   1. Landing renders (and scrolls to its launch button on a phone); /play without a route
 *      returns to it; rider & bike and the custom route dialog open on it and save.
 *   2. A built-in route loads; riding moves the rider, the HUD totals count up, the pack is
 *      listed near you, and crossing the line shows the lap summary.
 *   2b. Keyboard: W holds threshold power; Shift+W attacks on the sprint reserve; riders keep
 *       right; D steers right and A left (checked from the drawn position across the road).
 *   1b. With the server unreachable the landing says so and fills its route list once it is back.
 *   2c. While the world loads the rider waits at the start (pedalling does nothing, the clock stays
 *       at zero), the loading bar and its checklist rows never run backwards, and its percentage shows.
 *   3. The ride menu opens and closes (Escape opens it too); End ride shows the ride summary, which
 *      takes focus so Enter keeps riding, holds its numbers and stops the rider until then; a failed
 *      texture download does not break the ride; on a
 *      phone (upright and sideways) and a short laptop window the HUD panels fit without
 *      overlapping, the loading card fits the screen, the ride summary clears the grade strip, and a
 *      touch-only phone says how to pedal instead of listing keys and names its setup tabs in full.
 *   4b. Import failures (server unreachable, preparation failing) show readable copy where the rider
 *       can see it.
 *   4. A generated GPX imports as a stylized point-to-point route, rides to the finish,
 *      shows the finish card, and "Ride again" restarts with fresh totals.
 *   5. REAL_WORLD=1 also imports a short Novi Sad loop as a real-world route (needs network)
 *      and checks that mapped streets, buildings and the land-cover minimap load, that its
 *      preparation steps never go back, and that the ride clock starts when the world is shown.
 * Screenshots go to .test-artifacts/e2e/, the report to .test-artifacts/results/free-ride.json.
 * A step that throws is a failed check (the report is still written). Exit code 1 on any failure. */
import { mkdir } from 'node:fs/promises';
import { artifacts, base, chromium, GPU_ARGS, suite } from './e2e-lib.mjs';
const out = artifacts('e2e');
await mkdir(out, { recursive: true });
const { check, end } = suite('free-ride');
// (A map's label font cut off by the test's own reload: MapLibre draws those letters with a local font,
// "Unable to load glyph range … Rendering codepoint … locally instead"; the font server answers them.)
const IGNORED = [/React Router Future Flag/, /glBlitFramebuffer/, /too many errors/, /React DevTools/, /Unable to load glyph range \d+, \d+-\d+\. Rendering codepoint U\+[0-9A-F]+ locally instead/];

/** A GPX track: points along a polyline of [lat, lon] corners, one sample per ~`step` metres. */
function gpx(name, corners, step = 8, climb = 0) {
  const pts = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const [a, b] = [corners[i], corners[i + 1]];
    const metres = Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));
    const n = Math.max(1, Math.round(metres / step));
    for (let k = 0; k < n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  pts.push(corners.at(-1));
  const start = Date.parse('2026-05-01T08:00:00Z');
  const trkpts = pts.map(([lat, lon], i) => `<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>${(80 + climb * i / pts.length).toFixed(1)}</ele><time>${new Date(start + i * 2000).toISOString()}</time></trkpt>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="e2e"><trk><name>${name}</name><trkseg>${trkpts}</trkseg></trk></gpx>`;
}

async function waitForRide(page) {
  await page.waitForSelector('.op-loading', { state: 'attached', timeout: 15000 }).catch(() => {});
  await page.waitForSelector('.op-loading', { state: 'detached', timeout: 240000 });
  await page.waitForFunction(() => !!window.__openpackProfile, null, { timeout: 30000 });
}
const totals = page => page.$$eval('.hud-ride-stats [data-field=time], .hud-ride-stats [data-field=distance]', els => {
  const [time, km] = els.map(e => e.querySelector('.value').textContent);
  const [m, s, h] = time.split(':').map(Number).reverse().concat(0);
  return { seconds: (h * 60 + s) * 60 + m, km: Number(km), climb: NaN, text: els.map(e => e.innerText).join(' ').replace(/\s+/g, ' ') };
});

async function importRoute(page, file, contents, style, watchSteps = false) {
  await page.goto(`${base}/?setup=import`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.route-dropzone', { timeout: 30000 });
  await page.setInputFiles('input[type=file]', { name: file, mimeType: 'application/gpx+xml', buffer: Buffer.from(contents) });
  await page.waitForSelector('.route-preview-head', { timeout: 30000 });
  if (style === 'stylized') await page.click('input[value=stylized]');
  // The preparation list's active step, in order (index into the list).
  if (watchSteps) await page.evaluate(() => {
    window.__prepSteps = [];
    new MutationObserver(() => { const items = [...document.querySelectorAll('.route-prep li')], at = items.findIndex(li => li.dataset.state === 'active'); if (at >= 0 && window.__prepSteps.at(-1) !== at) window.__prepSteps.push(at); }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
  });
  await page.click('.setup-dialog-footer .setup-primary');
  await page.waitForURL(/map=route_/, { timeout: 240000 });
  // Reopen the prepared route with the profile API enabled (the step log survives a same-document visit only).
  const steps = await page.evaluate(() => window.__prepSteps);
  await page.goto(`${page.url()}&profile=1`, { waitUntil: 'domcontentloaded' });
  if (steps) await page.evaluate(s => { window.__prepSteps = s; }, steps);
  await waitForRide(page);
}

const browser = await (await chromium()).launch({ headless: true, args: GPU_ARGS });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORED.some(r => r.test(m.text()))) errors.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  const noNewErrors = (name, from) => check(`${name}: no page errors`, errors.length === from, errors.slice(from, from + 3).join(' | '));

  // 1. Landing and briefing.
  let mark = errors.length;
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  check('landing: launch button', await page.waitForSelector('.op-launch', { timeout: 30000 }).then(() => true, () => false));
  // A first visit goes straight to the routes: the first ride asks who's riding on its loading screen.
  check('landing: a first visit asks nothing', !(await page.$('.onboarding')));
  await page.screenshot({ path: `${out}landing.png` });
  // On a phone the landing scrolls, and the launch button can be reached and tapped.
  {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await phone.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    const tab = await phone.newPage();
    await tab.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await tab.waitForSelector('.op-launch', { timeout: 30000 });
    // Scroll the way a user does (programmatic scrolling also moves overflow:hidden boxes).
    await tab.mouse.move(195, 420);
    for (let i = 0; i < 6; i++) { await tab.mouse.wheel(0, 500); await tab.waitForTimeout(120); }
    await tab.waitForTimeout(300);
    const reach = await tab.$eval('.op-launch', el => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight, hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }; });
    await tab.screenshot({ path: `${out}landing-phone.png` });
    check('phone: launch button reachable', reach.top >= 0 && reach.bottom <= reach.height && reach.hit, JSON.stringify(reach));
    await phone.close();
  }
  // Everything before a ride lives on /: /play without a route goes home.
  await page.goto(`${base}/play`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL(url => new URL(url).pathname === '/', { timeout: 10000 }).catch(() => {});
  check('/play without a route redirects to /', new URL(page.url()).pathname === '/', page.url());
  // Rider & bike (the profile's tab, the rider standing over his bike beside it): the callsign and
  // the bike's paint persist. Bikes differ in looks only, so there is no bike to choose.
  await page.getByRole('button', { name: 'RIDER & BIKE' }).click();
  await page.waitForURL(/\/profile\/rider$/, { timeout: 5000 });
  await page.fill('.profile-panel input[maxlength="24"]', 'e2e rider');
  await page.press('.profile-panel input[maxlength="24"]', 'Enter');
  check('rider: no bike choice', await page.locator('.rider-bikes').count() === 0);
  await page.click('.look-picker [role=tab]:has-text("Bike")');
  // A guest picks from the presets; colours of their own come with a paid account.
  await page.click('.look-picker .look-custom-toggle');
  const lock = await page.evaluate(() => ({ locked: document.querySelector('.look-custom-toggle')?.hasAttribute('data-locked'), note: !!document.querySelector('.look-locked'), colours: document.querySelectorAll('.look-picker input[type=color]').length }));
  check('rider: a guest has the presets, not their own colours', lock.locked && lock.note && lock.colours === 0, JSON.stringify(lock));
  await page.click('.look-picker [data-bike-preset="night-speckle"]');
  check('rider: the speckle preset paints', await page.waitForFunction(() => JSON.parse(localStorage.getItem('op:bikeAppearance') || '{}').pattern === 'speckle', null, { timeout: 3000 }).then(() => true, () => false));
  await page.click('.look-picker [data-bike-preset="glacier"]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}rider.png` });
  const saved = await page.evaluate(() => ({ name: localStorage.getItem('op:name'), paint: JSON.parse(localStorage.getItem('op:bikeAppearance') || '{}') }));
  check('rider: callsign and bike paint saved', saved.name === 'e2e rider' && saved.paint.primary === '#329c99' && saved.paint.pattern === 'twotone', JSON.stringify(saved));
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'RIDER & BIKE' }).click();
  await page.waitForURL(/\/profile\/rider$/, { timeout: 5000 });
  check('rider: the callsign comes back in Rider & bike', await page.inputValue('.profile-panel input[maxlength="24"]') === 'e2e rider');
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.op-launch', { timeout: 30000 });
  // Custom route opens on / and closes again.
  await page.click('.custom-route-entry');
  check('custom route: opens on /', await page.waitForSelector('.route-workshop', { timeout: 5000 }).then(() => true, () => false));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.route-workshop', { state: 'detached', timeout: 5000 }).catch(() => {});
  noNewErrors('landing', mark);

  // 1b. Server unreachable: the landing says so, then fills its route list once it answers again.
  {
    const offline = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await offline.route(/\/api\/(maps|status)$/, route => route.abort('internetdisconnected'));
    await offline.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    const said = await offline.waitForFunction(() => /offline/i.test(document.querySelector('.op-rail-empty')?.textContent ?? ''), null, { timeout: 20000 }).then(() => true, () => false);
    await offline.unroute(/\/api\/(maps|status)$/);
    const rows = await offline.waitForSelector('.op-rail-row', { timeout: 30000 }).then(() => offline.$$eval('.op-rail-row', r => r.length), () => 0);
    check('offline landing: says the server is offline, then lists routes when it is back', said && rows > 0, `offline notice ${said}, ${rows} routes after reconnect`);
    await offline.close();
  }

  // 2. Built-in route: ride and count.
  mark = errors.length;
  await page.goto(`${base}/play?map=${process.env.MAP ?? 'alpine_loop'}&mode=free&profile=1`, { waitUntil: 'domcontentloaded' });
  // The first ride's setup (ridden through in e2e-features): skipped, the ride starts once loaded.
  check('ride: the first ride asks on its loading screen', await page.waitForSelector('.op-loading .onboarding', { timeout: 30000 }).then(() => true, () => false));
  await page.click('.onboarding footer .setup-text-button:has-text("Skip")').catch(() => {});
  await waitForRide(page);
  const before = await totals(page);
  check('ride: totals start at zero', before.seconds === 0 && before.km === 0, before.text);
  await page.evaluate(() => window.__openpackProfile.setPower(320));
  await page.waitForTimeout(15000);
  const after = await totals(page), speed = Number(await page.$eval('.ride-stat-main .value', el => el.textContent));
  check('ride: rider moves', speed > 5, `${speed} km/h`);
  check('ride: moving time counts', after.seconds >= 10, after.text);
  check('ride: distance counts', after.km > 0.02, after.text);
  await page.screenshot({ path: `${out}ride.png` });
  // The pack rides with you: nearby riders are listed with a gap in seconds.
  const nearby = await page.waitForSelector('.hud-nearby', { timeout: 20000 }).then(el => el.innerText(), () => '');
  check('pack: riders near you are listed with gaps', /you/.test(nearby) && (/[+−]\d/.test(nearby) || /wheel/.test(nearby)), nearby.replace(/\s+/g, ' '));
  const status = await page.evaluate(async () => (await fetch('/api/status')).json());
  check('status: the server counts you as riding', status.riding >= 1, JSON.stringify(status));
  // Crossing the line on a loop shows the lap summary.
  const loopLength = await page.evaluate(async name => (await (await fetch(`/api/maps/${name}`)).json()).map.length, process.env.MAP ?? 'alpine_loop');
  // A teleport starts from a standstill, and the Alpine Loop finishes on a climb (40 m took 17 s at
  // 320 W, over 30 s on a loaded machine): start 12 m out and allow for a slow frame rate.
  // A lap counts only once the far half of the loop has been ridden (a jump can't fake one): pass
  // through the middle first.
  await page.evaluate(length => window.__openpackProfile.teleport(length / 2), loopLength);
  await page.waitForTimeout(1500);
  await page.evaluate(length => window.__openpackProfile.teleport(length - 12), loopLength);
  const lapBanner = await page.waitForSelector('.hud-segment-banner:has-text("Lap 1")', { timeout: 45000 }).then(el => el.innerText(), () => '');
  check('loop: lap summary appears at the line', /LAP 1/i.test(lapBanner) && /km/.test(lapBanner), lapBanner.replace(/\s+/g, ' '));
  // The HUD's lap row: the next lap, and what's left of it (all of it, just over the line).
  const lapRow = await page.$eval('.ride-stat[data-field=lap]', el => el.innerText.replace(/\s+/g, ' ')).catch(() => '');
  const toGo = Number(lapRow.match(/^LAP 2 ([\d.]+) km to go$/)?.[1]);
  check('loop: the HUD\'s lap row says the lap and what\'s left of it', Math.abs(toGo - loopLength / 1000) < .3, `${lapRow} · loop ${(loopLength / 1000).toFixed(2)} km`);
  // That lap began mid-way (two jumps) on the keyboard: no lap record for the route, nor a best lap.
  const record = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('op:pb:')));
  check('loop: a lap begun mid-way on the keyboard sets no lap record', record.length === 0 && !/personal best/i.test(lapBanner), JSON.stringify(record));
  await page.screenshot({ path: `${out}lap.png` });
  const builtFloat = await page.evaluate(() => window.__openpackProfile.floaters());
  check('built-in ride: no floating props', builtFloat.floating === 0, JSON.stringify(builtFloat).slice(0, 300));
  noNewErrors('built-in ride', mark);

  // 2b. Keyboard riding: W holds threshold power; Shift+W attacks on the sprint reserve.
  {
    const kb = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await kb.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    await kb.goto(`${base}/play?map=${process.env.MAP ?? 'alpine_loop'}&mode=free&profile=1`, { waitUntil: 'domcontentloaded' });
    await waitForRide(kb);
    const power = () => kb.$eval('.ride-stat:nth-child(2) .value', el => Number(el.textContent));
    await kb.keyboard.down('KeyW'); await kb.waitForTimeout(2500);
    const steady = await power();
    await kb.keyboard.down('Shift'); await kb.waitForTimeout(2500);
    const surge = await power(), bar = await kb.$eval('.ride-reserve', el => ({ state: el.dataset.state, value: Number(el.getAttribute('aria-valuenow')) })).catch(() => null);
    await kb.screenshot({ path: `${out}attack.png` });
    await kb.keyboard.up('Shift'); await kb.waitForTimeout(2500);
    const after = await power();
    // Steering, judged from where the rider is drawn across the road (world geometry).
    const side = () => kb.evaluate(() => window.__openpackProfile.riderPose()?.rightOfCentre ?? NaN);
    const resting = await side();
    await kb.keyboard.down('KeyD'); await kb.waitForTimeout(1500); await kb.keyboard.up('KeyD');
    const right = await side();
    await kb.keyboard.down('KeyA'); await kb.waitForTimeout(2200); await kb.keyboard.up('KeyA');
    const left = await side();
    await kb.keyboard.up('KeyW');
    check('steering: riders keep right of the centre line', resting > .8 && resting < 2, `${resting.toFixed(2)} m right`);
    check('steering: D steers right, A steers left', right > resting + .5 && left < 0, `rest ${resting.toFixed(2)}, after D ${right.toFixed(2)}, after A ${left.toFixed(2)} m right of centre`);
    check('keyboard: W holds threshold power', steady > 200 && steady < 240, `${steady} W`);
    check('keyboard: Shift+W attacks above threshold', surge > 400, `${surge} W`);
    check('keyboard: attack draws on the sprint reserve', bar?.state === 'attack' && bar.value < 100, JSON.stringify(bar));
    check('keyboard: releasing Shift returns to threshold', after > 200 && after < 240, `${after} W`);
    await kb.waitForTimeout(1500);
    const coast = await kb.evaluate(() => window.__openpackProfile.riderPose());
    check('keyboard: releasing W stops pedalling while the bike coasts', coast.power < 2 && coast.speedMps > .5, `${coast.power.toFixed(1)} W, ${coast.speedMps.toFixed(2)} m/s`);
    await kb.keyboard.down('Space'); await kb.waitForTimeout(4000);
    const stopped = await kb.evaluate(() => window.__openpackProfile.riderPose());
    check('braking: Space brings the bike to a stop', stopped.brake > .95 && stopped.speedMps < .3, `${stopped.speedMps.toFixed(2)} m/s`);
    await kb.keyboard.down('KeyW'); await kb.waitForTimeout(1500);
    const held = await kb.evaluate(() => window.__openpackProfile.riderPose());
    check('braking: held brake wins over pedalling', held.speedMps < .3, `${held.speedMps.toFixed(2)} m/s`);
    await kb.keyboard.up('Space'); await kb.waitForTimeout(4000);
    const resumed = await kb.evaluate(() => window.__openpackProfile.riderPose());
    check('braking: releasing Space lets the rider accelerate again', resumed.brake < .05 && resumed.speedMps > 1, `${resumed.speedMps.toFixed(2)} m/s`);
    await kb.keyboard.down('KeyD'); await kb.waitForTimeout(3000);
    const edge = await side(); await kb.waitForTimeout(1500); const clamped = await side();
    check('steering: holding a direction stays within the road edge', edge < 3 && Math.abs(clamped - edge) < .1, `${edge.toFixed(2)} → ${clamped.toFixed(2)} m`);
    await kb.keyboard.up('KeyD'); await kb.keyboard.up('KeyW');
    await kb.close();
  }

  // 2c. While the world streams in (a slowed CPU stretches it), pedalling does not move the rider and
  // the loading bar only moves forward. Riding starts once the world is shown.
  {
    const slow = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await slow.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    const cdp = await slow.context().newCDPSession(slow);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await slow.goto(`${base}/play?map=volcanic_caldera&mode=free`, { waitUntil: 'domcontentloaded' });
    const samples = [];
    for (let i = 0; i < 900; i++) {
      const v = await slow.evaluate(() => ({ loading: !!document.querySelector('.op-loading:not(.op-loading-out):not(.route-status)'), hud: !!document.querySelector('.hud-ride-stats'), online: document.querySelector('.hud-menu-button')?.dataset.online === 'true', speed: Number(document.querySelector('.ride-stat-main .value')?.textContent ?? 0), pct: parseInt(document.querySelector('.op-loading-progress-pct')?.textContent ?? '', 10),
        // Checklist rows as fractions (Ready = done, k/N chunks, NN %), and whether the percentage is on screen.
        rows: [...document.querySelectorAll('.op-loading:not(.op-loading-out) .op-loading-stage-pct')].map(el => { const t = el.textContent ?? '', n = t.match(/^(\d+)\/(\d+)$/); return t === 'Ready' ? 1 : n ? Number(n[1]) / Number(n[2]) : parseInt(t, 10) / 100; }),
        label: (() => { const el = document.querySelector('.op-loading:not(.op-loading-out) .op-loading-progress-pct'), r = el?.getBoundingClientRect(); return !!el && !!r.width && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })() }));
      if (!v.loading && v.hud) break;
      if (v.loading) samples.push(v);
      // A held key repeats: the ride sees W the moment it listens.
      if (v.online) await slow.keyboard.down('KeyW');
      await slow.waitForTimeout(200);
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    // The last sample can race the hand-over, so it does not count.
    const held = samples.slice(0, -1).filter(s => s.online), moved = held.filter(s => s.speed > 0);
    const pcts = samples.map(s => s.pct).filter(Number.isFinite), back = pcts.filter((p, i) => i && p < pcts[i - 1] - .5);
    const clock = await totals(slow).catch(() => ({ seconds: NaN, text: '' }));
    for (let i = 0; i < 16; i++) { await slow.keyboard.down('KeyW'); await slow.waitForTimeout(250); }
    const rolling = Number(await slow.$eval('.ride-stat-main .value', el => el.textContent));
    await slow.keyboard.up('KeyW');
    check('loading: pedalling waits for the world (rider held at the start)', !moved.length && clock.seconds <= 1 && rolling > 3, `${held.length} samples while loading and connected, moving in ${moved.length}; clock at first frame ${clock.text}; ${rolling} km/h after`);
    check('loading: the bar never runs backwards', pcts.length > 2 && !back.length, `${pcts.length} readings: ${pcts.join(' ')}`.slice(0, 300));
    const rowsBack = samples.filter((s, i) => i && s.rows.length === samples[i - 1].rows.length && s.rows.some((f, k) => f < samples[i - 1].rows[k] - .005));
    check('loading: checklist rows never run backwards', samples.length > 2 && !rowsBack.length, rowsBack.slice(0, 3).map(s => s.rows.map(f => f.toFixed(2)).join('/')).join(' | ') || `${samples.length} readings`);
    check('loading: the percentage is shown above the bar', samples.some(s => s.label), `${samples.filter(s => s.label).length}/${samples.length} readings`);
    await slow.close();
  }

  // 3. Ride menu.
  await page.click('.hud-menu-button');
  check('menu: opens', await page.waitForSelector('[role=dialog]', { timeout: 5000 }).then(() => true, () => false));
  await page.screenshot({ path: `${out}menu.png` });
  await page.keyboard.press('Escape');
  check('menu: closes on Escape', await page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 }).then(() => true, () => false));
  await page.keyboard.press('Escape');
  check('menu: Escape in the ride opens it', await page.waitForSelector('.ride-menu', { timeout: 5000 }).then(() => true, () => false));
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 }).catch(() => {});
  // End ride: the menu's summary of the ride so far, then back to riding.
  await page.click('.hud-menu-button');
  await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  const rideSpeed = Number(await page.$eval('.ride-stat-main .value', el => el.textContent));
  await page.getByRole('button', { name: /End ride/i }).click();
  const summary = await page.waitForSelector('.route-complete', { timeout: 5000 }).then(el => el.innerText(), () => '');
  await page.screenshot({ path: `${out}summary.png` });
  check('end ride: summary shows distance, time, climb, speed and power', /RIDE SUMMARY/.test(summary) && /DISTANCE/.test(summary) && /MOVING TIME/.test(summary) && /AVG SPEED/.test(summary) && /(AVG|KEYBOARD|EST\.) POWER/.test(summary), summary.replace(/\s+/g, ' '));
  const summaryFocus = await page.waitForFunction(() => /Keep riding/i.test(document.activeElement?.textContent ?? ''), null, { timeout: 3000 }).then(() => true, () => false);
  check('end ride: the summary takes focus on Keep riding', summaryFocus, await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent?.slice(0, 20)}`));
  // The summary's numbers hold still while it is up (the profile's 320 W still drives the rider,
  // as a trainer would), and a held W does not pedal behind it.
  const card = () => page.$eval('.route-complete-stats', el => el.innerText.replace(/\s+/g, ' '));
  const cardFrom = await card();
  await page.keyboard.down('KeyW'); await page.waitForTimeout(3000); await page.keyboard.up('KeyW');
  const cardTo = await card(), heldSpeed = Number(await page.$eval('.ride-stat-main .value', el => el.textContent));
  check('end ride: the summary holds its numbers and the rider slows', cardFrom === cardTo && heldSpeed < rideSpeed / 2, `${rideSpeed} → ${heldSpeed} km/h; ${cardFrom} → ${cardTo}`);
  if (summaryFocus) await page.keyboard.press('Enter'); else await page.getByRole('button', { name: /Keep riding/i }).click();
  check('end ride: Keep riding closes the summary', await page.waitForSelector('.route-complete', { state: 'detached', timeout: 5000 }).then(() => true, () => false));
  await page.waitForTimeout(4000);
  const resumed = Number(await page.$eval('.ride-stat-main .value', el => el.textContent));
  check('end ride: Keep riding rides on', resumed > 3, `${resumed} km/h`);
  // Ride again from a ride not finished: a new ride, not the one just left carried on (it is still
  // being saved as ended while the route loads again).
  for (let i = 0; i < 60 && (await totals(page)).km < .25; i++) await page.waitForTimeout(1000);
  const left = await totals(page);
  await page.click('.hud-menu-button'); await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  await page.getByRole('button', { name: /End ride/i }).click();
  await page.waitForSelector('.route-complete', { timeout: 5000 });
  await page.getByRole('button', { name: 'Ride again' }).click();
  await waitForRide(page);
  const fresh = await totals(page);
  check('ride again (not finished): a new ride, its totals from zero', left.km >= .2 && fresh.seconds <= 3 && fresh.km < .02, `${left.text} → ${fresh.text}`);
  // The ride left stays in the ride log, once: the new ride's HUD doesn't take the last one's summary
  // for its own (it logged it again under the new ride, and the new ride's entry replaced it).
  const logAfter = async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('op:rides') ?? '[]'))).map(r => `${r.id}:${r.distance}`);
  const leftId = (await logAfter())[0]?.split(':')[0];
  // The new ride ridden and ended: both are in the log, each once.
  await page.evaluate(() => window.__openpackProfile.setPower(320));
  for (let i = 0; i < 60 && (await totals(page)).km < .25; i++) await page.waitForTimeout(1000);
  await page.click('.hud-menu-button'); await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  await page.getByRole('button', { name: /End ride/i }).click();
  await page.waitForSelector('.route-complete', { timeout: 5000 }); await page.waitForTimeout(500);
  const later = await logAfter(), newId = later[0]?.split(':')[0];
  check('ride again: the ride left stays in the ride log beside the new one', !!leftId && newId !== leftId && later.filter(e => e.startsWith(`${leftId}:`)).length === 1 && later.filter(e => e.startsWith(`${newId}:`)).length === 1, `${leftId} · ${JSON.stringify(later.slice(0, 3))}`);
  await page.getByRole('button', { name: /Keep riding/i }).click().catch(() => {});

  // 3b. A texture download that fails leaves an untextured road, not a broken ride.
  {
    const failing = await browser.newPage({ viewport: { width: 1280, height: 800 } }), crashes = [];
    await failing.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    // Development React reports boundary-caught errors as page errors; only other errors count.
    failing.on('pageerror', e => { if (e.message !== 'offline') crashes.push(e.message); });
    await failing.route(/\/api\/poly\/aerial_asphalt_01/, route => route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false,"error":"offline"}' }));
    await failing.goto(`${base}/play?map=${process.env.MAP ?? 'alpine_loop'}&mode=free&profile=1`, { waitUntil: 'domcontentloaded' });
    const loaded = await waitForRide(failing).then(() => true, () => false);
    check('asset failure: ride still loads without asphalt texture', loaded && crashes.length === 0 && await failing.$('.hud-ride-stats') !== null, crashes.join(' | '));
    await failing.screenshot({ path: `${out}asset-failure.png` });
    await failing.close();
  }

  // 3c. Small screens: every HUD panel stays on screen and none covers another, on a phone held
  // sideways and on a short laptop browser window.
  for (const [width, height, label] of [[844, 390, 'phone sideways'], [390, 844, 'phone upright'], [1366, 650, 'short laptop']]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1000, isMobile: width < 1000 });
    await context.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    const small = await context.newPage();
    // Record the world-loading card's box and any truncated stage name while it is up.
    await small.addInitScript(() => {
      const watch = () => {
        const card = document.querySelector('.op-loading:not(.route-status):not(.op-loading-out) .op-loading-content');
        if (card) {
          const r = card.getBoundingClientRect(), cut = [...card.querySelectorAll('.op-loading-stage-label')].filter(l => l.scrollWidth > l.clientWidth + 1).map(l => l.textContent);
          const seen = window.__loadingCard ?? { top: Infinity, bottom: -Infinity, cut: [] };
          window.__loadingCard = { top: Math.min(seen.top, r.top), bottom: Math.max(seen.bottom, r.bottom), height: innerHeight, cut: [...new Set([...seen.cut, ...cut])] };
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    });
    await small.goto(`${base}/play?map=${process.env.MAP ?? 'alpine_loop'}&mode=free&profile=1`, { waitUntil: 'domcontentloaded' });
    await waitForRide(small).catch(() => {});
    await small.waitForTimeout(1500);
    const layout = await small.evaluate(() => {
      const boxes = [...document.querySelectorAll('.hud-help, .hud-ride-stats, .hud-minimap, .hud-grade, .hud-nearby')]
        .map(el => ({ name: el.className.split(' ')[0], r: el.getBoundingClientRect() })).filter(b => b.r.width > 0);
      const off = boxes.filter(b => b.r.left < 0 || b.r.top < 0 || b.r.right > innerWidth + 1 || b.r.bottom > innerHeight + 1).map(b => b.name);
      const overlaps = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) overlaps.push(`${boxes[i].name}×${boxes[j].name}`);
      }
      return { panels: boxes.length, off, overlaps };
    });
    await small.screenshot({ path: `${out}hud-${width}x${height}.png` });
    check(`${label}: HUD panels on screen, none overlapping`, layout.panels >= 4 && !layout.off.length && !layout.overlaps.length, JSON.stringify(layout));
    if (width < height) {
      // The ride carries no key-hint text (the keys are listed in the pause menu).
      check(`${label}: no key-hint text over the road`, !(await small.$('.hud-key-hint')));
      // Ride setup (menu → Sensors & power): the five device tabs keep their whole names.
      await small.locator('.hud-menu-button').tap();
      await small.getByRole('tab', { name: 'Setup' }).tap();
      await small.getByRole('button', { name: /Sensors & power/ }).tap();
      const cut = await small.waitForSelector('.device-role-tabs', { timeout: 5000 }).then(() => small.$$eval('.device-role-tabs button>span', s => s.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)), () => ['(no tabs)']);
      check(`${label}: setup tabs show their full names`, !cut.length, cut.join(', ') || 'all whole');
      // Closing setup goes back to the (pause) menu; closing that goes back to the ride.
      await small.locator('[role=dialog] [data-dialog-close]').first().tap();
      await small.waitForSelector('.ride-menu', { timeout: 5000 }).catch(() => {});
      await small.locator('[role=dialog] [data-dialog-close]').first().tap();
      await small.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 }).catch(() => {});
    }
    if (width < 1000) {
      const card = await small.evaluate(() => window.__loadingCard ?? null);
      check(`${label}: loading card fits the screen, stage names whole`, card && card.top >= 0 && card.bottom <= card.height + 1 && !card.cut.length, JSON.stringify(card));
      // The summary a rider opens from the menu sits clear of the grade strip and the other panels.
      await small.locator('.hud-menu-button').tap();
      await small.waitForSelector('.ride-menu', { timeout: 5000 });
      await small.locator('.ride-menu-top button', { hasText: 'End ride' }).tap();
      await small.waitForSelector('.route-complete', { timeout: 5000 });
      const card2 = await small.evaluate(() => {
        const s = document.querySelector('.route-complete').getBoundingClientRect(), hits = [];
        for (const el of document.querySelectorAll('.hud-grade, .hud-minimap, .hud-help')) { const r = el.getBoundingClientRect(); if (r.width && Math.min(s.right, r.right) - Math.max(s.left, r.left) > 2 && Math.min(s.bottom, r.bottom) - Math.max(s.top, r.top) > 2) hits.push(el.className.split(' ')[0]); }
        return { top: Math.round(s.top), bottom: Math.round(s.bottom), hits };
      });
      await small.screenshot({ path: `${out}summary-${width}x${height}.png` });
      check(`${label}: ride summary clears the grade strip and panels`, card2.top >= 0 && card2.bottom <= height && !card2.hits.length, JSON.stringify(card2));
    }
    await context.close();
  }

  // 4b. Import failures: readable copy, shown where the rider can see it (not below the fold).
  {
    const imp = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await imp.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
    const alertShown = () => imp.waitForSelector('.route-alert', { timeout: 20000 }).then(() => imp.waitForTimeout(800)).then(() => imp.$eval('.route-alert', el => { const r = el.getBoundingClientRect(), b = el.closest('.setup-dialog-body').getBoundingClientRect(); return { text: el.innerText.replace(/\s+/g, ' '), inView: r.top >= b.top - 1 && r.bottom <= b.bottom + 1 }; })).catch(e => ({ text: `(none: ${e.message.slice(0, 60)})`, inView: false }));
    await imp.goto(`${base}/?setup=import`, { waitUntil: 'domcontentloaded' });
    await imp.waitForSelector('.route-dropzone', { timeout: 30000 });
    await imp.setInputFiles('input[type=file]', { name: 'e2e-fail.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx('E2E failing import', [[46.02, 14.50], [46.024, 14.506], [46.027, 14.505]], 8, 12)) });
    await imp.waitForSelector('.route-preview-head', { timeout: 30000 });
    // Real world, and its preparation fails half way.
    await imp.route(/\/api\/routes\/terrain/, route => route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: '{"stage":"map","completed":0,"total":2}\n{"stage":"match"}\n{"stage":"error","error":"Street matching failed near this track."}\n' }));
    await imp.click('.setup-dialog-footer .setup-primary');
    const failed = await alertShown(), fallback = await imp.$('.route-alert button');
    check('import: a failed real-world preparation is shown in view, with stylized scenery offered', failed.inView && /Street matching failed/.test(failed.text) && !!fallback, JSON.stringify(failed));
    await imp.unroute(/\/api\/routes\/terrain/);
    // Stylized, with the server unreachable.
    await imp.click('input[value=stylized]');
    await imp.route(/\/api\/routes$/, route => route.abort('internetdisconnected'));
    await imp.click('.setup-dialog-footer .setup-primary');
    const offline = await alertShown();
    check('import: server unreachable reads as such, in view', offline.inView && /reach the OpenPack server/.test(offline.text) && !/Failed to fetch/i.test(offline.text), JSON.stringify(offline));
    await imp.close();
  }

  // 4. Stylized point-to-point import, finish and restart.
  mark = errors.length;
  await importRoute(page, 'e2e-open.gpx', gpx('E2E point to point', [[46.02, 14.50], [46.024, 14.506], [46.027, 14.505]], 8, 12), 'stylized');
  const map = await page.evaluate(async () => { const name = new URLSearchParams(location.search).get('map'); return (await (await fetch(`/api/maps/${name}`)).json()).map; });
  check('import: point-to-point route saved', map && map.closed === false && map.length > 700, map ? `${Math.round(map.length)} m` : 'missing');
  await page.evaluate(length => { window.__openpackProfile.setPower(320); window.__openpackProfile.teleport(length - 60); }, map.length);
  check('finish: card appears', await page.waitForSelector('.route-complete', { timeout: 60000 }).then(() => true, () => false));
  await page.screenshot({ path: `${out}finish.png` });
  const finishText = await page.$eval('.route-complete', el => el.innerText.replace(/\s+/g, ' ')).catch(() => '');
  check('finish: shows totals and both next steps', /MOVING TIME/.test(finishText) && /RIDE AGAIN/i.test(finishText) && /CHOOSE A ROUTE/i.test(finishText), finishText);
  await page.getByRole('button', { name: 'Ride again' }).click();
  await waitForRide(page);
  const again = await totals(page);
  check('ride again: finish card gone', await page.$('.route-complete') === null);
  check('ride again: totals reset', again.seconds <= 2 && again.km < 0.02, again.text);
  noNewErrors('stylized import', mark);

  // 5. Optional real-world import (network).
  if (process.env.REAL_WORLD) {
    mark = errors.length;
    const loop = [[45.2550, 19.8420], [45.2575, 19.8455], [45.2552, 19.8500], [45.2528, 19.8462], [45.2550, 19.8420]];
    await importRoute(page, 'e2e-novi-sad.gpx', gpx('E2E Novi Sad loop', loop, 6), 'real', true);
    const steps = await page.evaluate(() => window.__prepSteps ?? []);
    check('real world: preparation steps never go back', steps.length > 1 && steps.every((s, i) => !i || s >= steps[i - 1]), steps.join(' → '));
    const start = await totals(page);
    check('real world: the ride clock starts when the world is shown', start.seconds <= 2, start.text);
    await page.waitForTimeout(8000);
    const layers = await page.evaluate(() => ({ streetChunks: window.__openpackProfile.sceneStats().streetChunks, buildings: window.__openpackProfile.layer('Mapped buildings', true) }));
    check('real world: mapped streets painted into the ground', layers.streetChunks > 0, JSON.stringify(layers));
    check('real world: mapped buildings rendered', layers.buildings > 0, JSON.stringify(layers));
    const float = await page.evaluate(() => window.__openpackProfile.floaters());
    check('real world: no floating props (trees, lamps, bushes on the ground)', float.checked > 20 && float.floating === 0, JSON.stringify(float).slice(0, 300));
    check('real world: OpenStreetMap credit shown', await page.getByText('© OpenStreetMap contributors', { exact: false }).count() > 0);
    await page.screenshot({ path: `${out}real-world.png` });
    noNewErrors('real-world import', mark);
  }
} catch (error) {
  check('free ride: ran to the end', false, String(error?.message ?? error).split('\n')[0]);
} finally {
  await browser.close();
}
await end({ screenshots: out });
