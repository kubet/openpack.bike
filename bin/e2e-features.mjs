/** The ride's features end to end in a real browser, section by section: each in its own browser
 * context, so one that fails or times out is recorded and the next still runs. Needs the game
 * server and the Go API (rooms, accounts, the phone link) running.
 *
 *   node bin/e2e-features.mjs                          OPENPACK_URL, default http://localhost:3000
 *   E2E_ONLY=group,speech node bin/e2e-features.mjs    sections by (part of their) name
 *
 * Sections: onboarding · race · race finish · race field · modes · catalog · ghost · ride page · ride ons · segment boards · zwift hub · workout on a trainer · 3D frame rate · typed workout · controls · phone link · simple mode ·
 * public road · custom route privacy · account · power match and spin-down · basic trainer ·
 * work me out · work me out by the heart · planned workouts · own colours · ride photos · keep together · draft and fire · group workout · heart rate ·
 * speech · calories; then no page errors in the rides. Screenshots: .test-artifacts/features/; the report:
 * .test-artifacts/results/features.json. Exit code 1 on any failed check. */
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { artifacts, base, chromium, GPU_ARGS, suite } from './e2e-lib.mjs';

const out = artifacts('features');
await mkdir(out, { recursive: true });
const { check, skip, section: suiteSection, end } = suite('features');
const MAP = 'desert_oval';
// A route on the home page's list (the catalog: catalogRoutes.ts), its shortest: picked there by name.
const LISTED = 'harbour crit', GHOST_MAP = 'harbour_crit';
const IGNORED = [/React Router Future Flag/, /glBlitFramebuffer/, /too many errors/, /React DevTools/];
const pageErrors = [];
const browser = await (await chromium()).launch({ headless: true, args: GPU_ARGS });
// Every context's pages count their errors (sections make their own contexts as well as `context`),
// and its init scripts run on the app's pages only: a new tab's blank page (and the mini view's) has
// no storage, and reading it there throws.
const newContext = browser.newContext.bind(browser);
const live = new Set();
browser.newContext = async options => {
  const c = await newContext(options), add = c.addInitScript.bind(c);
  live.add(c); c.on('close', () => live.delete(c));
  c.on('page', p => p.on('pageerror', e => { if (!IGNORED.some(r => r.test(e.message))) pageErrors.push(e.message); }));
  c.addInitScript = (script, arg) => typeof script === 'function' ? add(`if (location.protocol.startsWith('http')) (${script})(${JSON.stringify(arg)});`) : add(script, arg);
  return c;
};
// A section that throws closes the pages it opened: left riding, they slow every section after it.
const section = (label, run) => suiteSection(label, async () => {
  const before = new Set(live);
  try { await run(); } catch (error) { await Promise.all([...live].filter(c => !before.has(c)).map(c => c.close().catch(() => {}))); throw error; }
});
/** A private room's code (the invite link's). */
const roomCode = () => Array.from({ length: 8 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');
/** A browser context: set up (unless `fresh`), in simple mode when asked, `storage` in place. */
async function context({ fresh = false, simple = false, storage = {}, viewport = { width: 1280, height: 800 } } = {}) {
  const c = await browser.newContext({ viewport, locale: 'en-GB', acceptDownloads: true });
  c.setDefaultTimeout(15000);
  await c.addInitScript(({ fresh, simple, storage }) => {
    if (!fresh) localStorage.setItem('op:onboarded', '1');
    if (simple) localStorage.setItem('op:renderQuality', 'simple');
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
  }, { fresh, simple, storage });
  return c;
}
/** Onto the ride (in 3D with the profiling API, or the simple view), ready. */
async function ride(page, query = '', simple = false, map = MAP) {
  await page.goto(`${base}/play?map=${map}&profile=1${query}`);
  if (simple) await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  else await page.waitForSelector('.op-loading', { state: 'detached', timeout: 150000 }).catch(() => {});
}
// Frames drawn a second over two (counted on the scene's own before-render, which keeps running).
const renders = page => page.evaluate(() => new Promise(res => { const s = window.__openpackProfile.scene(); let n = 0; const prev = s.onBeforeRender; s.onBeforeRender = function (...a) { n++; return prev.apply(this, a); }; setTimeout(() => { s.onBeforeRender = prev; res(n / 2); }, 2000); }));
const station = page => page.evaluate(() => window.__openpackProfile.pos().s);
/** The names in a rider's "riders near you" list. */
const nearby = page => page.$$eval('.hud-nearby-row span', els => els.map(e => e.textContent));
const sees = (page, name, yes = true) => page.waitForFunction(([n, yes]) => [...document.querySelectorAll('.hud-nearby-row span')].some(s => s.textContent.includes(n)) === yes, [name, yes], { timeout: 8000 }).then(() => true, () => false);

/** A smart trainer in the page (FTMS): 30 km/h, 90 rpm, around 150 W, ERG acknowledged; its writes on
 *  window.__bt; with window.__simHr set first, a heart rate in its data (changed by setting it). For
 *  the onboarding, workout and Work me out sections. */
const simulatedTrainer = () => {
    if (!location.protocol.startsWith('http')) return;
    // window.__simFresh (set before this script): a first visit's storage, as it is.
    if (!window.__simFresh) { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:ftp', '200'); }
    const writes = [], zwiftWrites = [];
    class Char extends EventTarget {
      value = new DataView(new ArrayBuffer(8)); started = false;
      constructor(log = writes) { super(); this.log = log; }
      async startNotifications() { this.started = true; return this; } async stopNotifications() { this.started = false; return this; } async readValue() { return this.value; }
      async writeValueWithResponse(bytes) { const d = [...bytes]; this.log.push(d); if (this.log === writes) setTimeout(() => this.emit([128, d[0], 1]), 0); }
      emit(bytes) { if (!this.started) return; this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    }
    const bike = new Char(), feature = new Char(), control = new Char(), status = new Char();
    // window.__simHr (set before this script): the trainer reports a heart rate too (FTMS's own field).
    const withHr = typeof window.__simHr === 'number';
    feature.value.setUint32(0, (1 << 14) | 2 | (withHr ? 1 << 10 : 0), true); feature.value.setUint32(4, (1 << 13) | 8, true);
    const services = new Map([[0x1826, new Map([[0x2ad2, bike], [0x2acc, feature], [0x2ad9, control], [0x2ada, status]])]]);
    // window.__simZwiftHub (set before this script): the trainer speaks Zwift's protocol too (a Zwift Hub).
    if (window.__simZwiftHub) services.set('00000001-19ca-4651-86e5-fa29dcdd09d1', new Map([['00000002-19ca-4651-86e5-fa29dcdd09d1', new Char([])], ['00000003-19ca-4651-86e5-fa29dcdd09d1', new Char(zwiftWrites)]]));
    const trainer = new EventTarget(); trainer.id = 'trainer'; trainer.name = 'Smart trainer';
    trainer.gatt = { connected: false, connect: async () => { trainer.gatt.connected = true; return trainer.gatt; }, disconnect: () => { trainer.gatt.connected = false; trainer.dispatchEvent(new Event('gattserverdisconnected')); }, getPrimaryService: async s => { const c = services.get(s); if (!c) throw new Error('absent'); return { getCharacteristic: async k => { const x = c.get(k); if (!x) throw new Error('absent'); return x; } }; } };
    // 30 km/h, 90 rpm, around 150 W.
    let i = 0;
    setInterval(() => { const b = new Uint8Array(withHr ? 9 : 8), v = new DataView(b.buffer); v.setUint16(0, withHr ? 0x244 : 0x44, true); v.setUint16(2, 3000, true); v.setUint16(4, 180, true); v.setInt16(6, 145 + (i++ % 11), true); if (withHr) b[8] = window.__simHr; bike.emit(b); }, 250);
    window.__bt = { writes, zwiftWrites };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [trainer], requestDevice: async () => trainer } });
  };

/** A rider who can race (raceAccess.ts): signed in by emailed code, on measured power (the power
 *  meter in the browser, fakeMeter, paired on the home page; `meter: false`: signed in on the
 *  keyboard), back on the home page. `gone()` deletes the account (its rides and times with it). */
async function racer(name, storage = {}, { meter = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  if (meter) await ctx.addInitScript(fakeMeter, name);
  await ctx.addInitScript(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, { 'op:onboarded': '1', 'op:renderQuality': 'simple', 'op:name': name, 'op:weight': '75', ...storage });
  const page = await ctx.newPage(), email = `e2e-race-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  await page.goto(`${base}/`); await page.click('.op-account-chip'); await page.waitForURL(/\/profile\/account$/);
  const dialog = page.locator('.profile-panel');
  await dialog.getByLabel('Email').fill(email); await dialog.getByRole('button', { name: 'Email me a code' }).click();
  await dialog.locator('.account-code-input').fill((await dialog.locator('.ride-save-note b').innerText()).trim()); await dialog.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.op-account-chip[data-signed-in=true]', { timeout: 8000 });
  await page.goto(`${base}/`);
  if (meter) {
    await page.getByRole('button', { name: /^Power:.*Manage$/ }).click();
    await page.getByRole('button', { name: /Pair power$/ }).click(); await page.locator('[data-device-id="meter"]').waitFor();
    await page.keyboard.press('Escape');
  }
  const gone = () => page.evaluate(email => fetch('/api/v1/me', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmEmail: email }) }).then(r => r.status), email);
  return { ctx, page, email, gone };
}
/** Onto a ride (simple mode) with the meter back and sending (it reconnects by itself). */
async function rideOnMeter(page, query = '', map = MAP) {
  await ride(page, query, true, map);
  await page.waitForFunction(() => Number(document.querySelector('.ride-stat-main')?.parentElement?.innerText.match(/POWER\s+(\d+)/)?.[1] ?? 0) > 100, null, { timeout: 15000 }).catch(() => {});
}

// 1. A first ride (a fresh browser): its setup on the loading screen, who's riding and the trainer,
// and the world held for it.
await section('onboarding', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  ctx.setDefaultTimeout(15000);
  await ctx.addInitScript(() => { window.__simFresh = true; });
  await ctx.addInitScript(simulatedTrainer);
  const page = await ctx.newPage();
  await page.goto(`${base}/`);
  check('onboarding: a first visit goes straight to the routes', await page.waitForSelector('.op-launch').then(async () => !(await page.$('.onboarding')), () => false));
  await page.goto(`${base}/play?map=${MAP}&profile=1`, { waitUntil: 'domcontentloaded' });
  check('onboarding: a first ride asks on its loading screen', await page.waitForSelector('.op-loading .onboarding').then(() => true, () => false));
  check('onboarding: Next waits for a weight', await page.isDisabled('.onboarding footer .setup-primary'));
  await page.fill('.onboarding input[type=text]', 'Setup e2e');
  await page.fill('.onboarding input[inputmode=decimal]', '156');
  await page.click('.onboard-unit button:has-text("lb")');
  await page.click('.onboard-levels button:has-text("I ride regularly")');
  await page.click('.onboarding footer .setup-primary');
  await page.click('.onboard-pair >> nth=0');
  const live = await page.waitForSelector('.onboard-devices li[data-paired=true] .onboard-live[data-live=true]', { timeout: 10000 }).then(() => page.textContent('.onboard-devices li[data-paired=true]'), () => '');
  check('onboarding: the trainer pairs there and reads live', /Smart trainer/.test(live) && /1[45]\dW/.test(live.replace(/\s+/g, '')), live.replace(/\s+/g, ' '));
  // A friend on the road: the new rider joins the room only once the setup is done, under its callsign.
  const friend = await (await context({ simple: true })).newPage();
  await ride(friend, '', true);
  await page.waitForSelector('.onboarding footer .setup-primary[data-ride-now=true]', { timeout: 150000 });
  await page.waitForTimeout(1500);
  const held = await page.evaluate(() => ({ overlay: !!document.querySelector('.op-loading:not(.op-loading-out) .onboarding'), kicker: document.querySelector('.op-loading-kicker')?.textContent, button: document.querySelector('.onboarding footer .setup-primary')?.textContent }));
  check('onboarding: loaded, the world waits for the rider to press Ride, out of the room meanwhile', held.overlay && /WORLD READY/.test(held.kicker) && held.button === 'Ride' && await sees(friend, 'Setup e2e', false) && !(await nearby(friend)).some(n => n.includes('Setup e2e')), JSON.stringify(held));
  await page.click('.onboarding footer .setup-primary');
  await page.waitForSelector('.op-loading', { state: 'detached', timeout: 10000 });
  const stored = await page.evaluate(() => ({ weight: localStorage.getItem('op:weight'), ftp: localStorage.getItem('op:ftp'), name: localStorage.getItem('op:name'), done: localStorage.getItem('op:onboarded'), focus: document.activeElement?.tagName }));
  check('onboarding: Ride keeps 156 lb as 70.8 kg (156 lb back, not 157), an estimated FTP and the callsign, and rides', stored.weight === '70.8' && Number(stored.ftp) > 150 && stored.name === 'Setup e2e' && stored.done === '1' && stored.focus === 'CANVAS', JSON.stringify(stored));
  check('onboarding: then joins the room under that callsign', await sees(friend, 'Setup e2e'));
  await friend.context().close(); await ctx.close();
  // Skipped: the ride starts as soon as it can, and the next ride doesn't ask.
  const c = await context({ fresh: true, simple: true }), p = await c.newPage();
  await p.goto(`${base}/play?map=${MAP}`);
  await p.waitForSelector('.onboarding');
  await p.click('.onboarding footer .setup-text-button:has-text("Skip")');
  const rode = await p.waitForSelector('.simple-map canvas').then(() => true, () => false) && !(await p.$('.onboarding'));
  // On the keyboard, standing still: how to ride, said in the middle; gone once the rider rolls.
  const hint = await p.waitForSelector('[data-start-hint]', { timeout: 10000 }).then(el => el.innerText(), () => '');
  await p.click('body', { position: { x: 640, y: 400 } }); await p.keyboard.down('w'); await p.waitForTimeout(2500); await p.keyboard.up('w');
  const hintGone = !(await p.$('[data-start-hint]'));
  check('onboarding: on the keyboard, a rider not moving yet is told to hold W; gone once they roll', /Hold W to ride/i.test(hint) && hintGone, `${hint.replace(/\s+/g, ' ')} · gone ${hintGone}`);
  await p.reload(); await p.waitForSelector('.simple-map canvas');
  check('onboarding: Skip rides at once, and is not asked again', rode && !(await p.$('.onboarding')) && await p.evaluate(() => localStorage.getItem('op:onboarded')) === '1');
  await c.close();
});

// 2. Races (a private room, so nobody else is pulled in): for riders with an account on measured
// power. A guest is told so, with nothing to start; a racer's countdown, place, and a race left
// called off.
await section('race', async () => {
  const guest = await (await context({ simple: true })).newPage();
  await ride(guest, `&room=${roomCode()}`, true);
  await guest.keyboard.press('Escape'); await guest.waitForSelector('.ride-menu');
  const told = await guest.$eval('.race-setup', el => el.innerText).catch(() => ''), start = await guest.$('.race-setup button:has-text("Start a race")');
  check('race: a guest is told races are for riders with an account, and has no start', /Races are for riders with an account/.test(told) && !start, told.replace(/\s+/g, ' '));
  await guest.context().close();
  const { ctx, page, gone } = await racer('Racer e2e');
  await rideOnMeter(page, `&room=${roomCode()}`);
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.click('.race-setup button:has-text("Start a race")');
  check('race: counts down', await page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 5000 }).then(() => true, () => false));
  const racing = await page.waitForSelector('.race-panel[data-phase=racing]', { timeout: 25000 }).then(async el => ({ text: await el.innerText(), category: await el.getAttribute('data-category') }), () => ({ text: '', category: null }));
  check('race: starts on measured power, with your place', /^RACE · 1ST OF \d/i.test(racing.text) && racing.category === 'trainer', JSON.stringify(racing));
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.click('.race-setup button:has-text("Leave the race")'); await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  check('race: a solo race left is called off', !(await page.$('.race-panel')));
  // A loop is raced in laps: the menu offers them, and the race says how many.
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  const lengths = await page.$$eval('.race-setup select option', os => os.map(o => o.textContent));
  await page.locator('.race-setup select').selectOption({ label: lengths.find(l => /^3 laps/.test(l)) ?? '' }).catch(() => {});
  await page.click('.race-setup button:has-text("Start a race")');
  const laps = await page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 5000 }).then(el => el.innerText(), () => '');
  check('race: a loop is raced in laps, and the race says how many', lengths[0]?.startsWith('1 lap') && lengths.some(l => /^3 laps · /.test(l)) && !lengths.some(l => /^\d+ km$/.test(l)) && /^RACE · 3 LAPS · /.test(laps), `${lengths.join(' | ')} → ${laps.split('\n')[0]}`);
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.click('.race-setup button:has-text("Leave the race")'); await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  // The menu's Time trial: ticked, the button starts one, and the room's race is one.
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.locator('.race-setup').getByLabel('Time trial').check();
  await page.locator('.race-setup').screenshot({ path: `${out}race-setup-tt.png` });
  await page.click('.race-setup button:has-text("Start a time trial")');
  const tt = await page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 5000 }).then(el => el.innerText(), () => '');
  check('race: the ride menu starts a time trial too', /^TIME TRIAL ·/.test(tt) && /no one drafts/.test(tt), tt.replace(/\s+/g, ' '));
  // The meter goes silent in the countdown: told in the countdown, out at the start (the rooms keep a
  // reading at the gun), and told why, not just a panel gone.
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.__opQuiet = true; });
  const warned = await page.waitForFunction(() => /No power reading/.test(document.querySelector('.race-panel[data-phase=countdown]')?.textContent ?? ''), null, { timeout: 12000 }).then(() => true, () => false);
  const outTold = await page.waitForFunction(() => /Out at the start/.test(document.querySelector('.hud-segment-banner')?.textContent ?? ''), null, { timeout: 25000 }).then(() => page.textContent('.hud-segment-banner'), () => '');
  check('race: a meter silent at the start is out of the race, and told why', warned && /no power reading/i.test(outTold ?? ''), `${warned} · ${(outTold ?? '').replace(/\s+/g, ' ')}`);
  await page.evaluate(() => { window.__opQuiet = false; });
  await gone(); await ctx.close();
});

// 2b. A race ridden to the finish on a power meter (one 1.4 km lap against the pack): placed, the
// numbers verified, and the ride keeps it.
await section('race finish', async () => {
  const { ctx, page, gone } = await racer('Finisher e2e');
  // A power model with a small W′ (CP 150 W, 5 kJ): riding the race well over CP, it's spent by the final.
  await page.route('**/api/v1/me/fitness**', r => r.fulfill({ json: { rides: 5, curve90: [], curveAll: [], pmc: [], model: { cp: 150, wPrime: 5000, pmax: 900, eftp: 160, cpSee: 2, wPrimeSee: 300, cpSeePct: 1, wPrimeSeePct: 6, ok: true, points: [] }, recovery: { r: 1, rides: 0, bounds: [] } } }));
  await rideOnMeter(page, `&room=${roomCode()}`);
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  const lap = await page.$eval('.race-setup select option', o => o.textContent);
  await page.click('.race-setup button:has-text("Start a race")');
  await page.waitForSelector('.race-panel[data-phase=racing]', { timeout: 25000 });
  // While racing, W′ shows once it runs low (the mocked 5 kJ model is spent at 260 W).
  const wLive = await page.waitForSelector('.race-panel[data-phase=racing] .race-wbal', { timeout: 30000 }).then(el => el.innerText(), () => '');
  await page.locator('.race-panel').screenshot({ path: `${out}race-wbal.png` }).catch(() => {});
  check('race finish: while racing, W′ shows once it runs low (the rider\'s own model)', /^W′ (\d+ % left|spent)$/.test(wLive), wLive);
  const results = await page.waitForSelector('.race-panel[data-phase=results]', { timeout: 300000 }).then(async el => ({ text: await el.innerText(), category: await el.getAttribute('data-category'), mine: await el.$eval('li[data-me=true]', li => li.innerText).catch(() => '') }), () => null);
  await page.screenshot({ path: `${out}race-results.png` });
  // Under it, why it went so: where the gap to the winner grew (or where you won it), and the draft.
  const why = await page.waitForSelector('.race-why', { timeout: 5000 }).then(el => el.innerText(), () => '');
  check('race finish: a line says why (where the gap grew, the W′ left for the final, how much out of the draft)', /W′ at \d+ % with 0\.5 km to go/.test(why) && /\d+ % of the race out of the draft\.$/.test(why), why);
  check('race finish: a lap raced to the finish shows the results, the numbers verified', !!results && results.category === 'trainer' && /^1 lap/.test(lap) && /Your numbers are verified/.test(results.text), JSON.stringify({ lap, ...results }));
  check('race finish: your row has a place and a time', !!results && /^\d+\s/.test(results.mine) && /\d:\d\d\.\d/.test(results.mine), results?.mine);
  // The ride, saved, keeps the race: its history says how it went.
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.click('.menu-save'); await page.waitForSelector('.menu-save[data-saved=true]', { timeout: 8000 }).catch(() => {});
  // The ride's summary names the race too.
  await page.click('.menu-end');
  const summary = await page.waitForSelector('.route-complete', { timeout: 8000 }).then(el => el.innerText(), () => '');
  check('race finish: the ride summary says how the race went', /Race 1\.4 km · \d+(st|nd|rd|th) of \d+ · \d:\d\d\.\d/.test(summary), summary.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('[data-summary-resume]'); await page.waitForSelector('.route-complete', { state: 'detached' });
  // Everyone in (or the time after the first person home is up): the same race again, in one press.
  const again = await page.waitForSelector('.race-panel[data-phase=results] .race-again', { timeout: 240000 }).then(async el => { const label = await el.innerText(); await el.click(); return label; }, () => '');
  const next = await page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 8000 }).then(el => el.innerText(), () => '');
  check('race finish: Race again starts the same race', /^Race again · 1\.4 KM$/i.test(again) && /RACE · 1\.4 KM/.test(next), `${again} → ${next.split('\n')[0]}`);
  await page.goto(`${base}/profile/rides`);
  const history = await page.waitForSelector('.rides-row', { timeout: 10000 }).then(el => el.innerText(), () => '');
  check('race finish: the saved ride says how the race went', /Race \d+(st|nd|rd|th) of \d+/.test(history), history.replace(/\s+/g, ' ').slice(0, 120));
  await gone(); await ctx.close();
});

/** A power meter in the browser (Web Bluetooth's cycling power service): around 260 W, never the
 *  same for long, granted to this site (getDevices), so a saved setup can come back. */
function fakeMeter(name) {
  if (!location.protocol.startsWith('http')) return;
  localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:name', name);
    class Char extends EventTarget {
      value = new DataView(new ArrayBuffer(8)); started = false;
      async startNotifications() { this.started = true; return this; } async stopNotifications() { this.started = false; return this; } async readValue() { return this.value; }
      emit(bytes) { if (!this.started) return; this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    }
    const power = new Char(), feature = new Char(), meter = new EventTarget();
    meter.id = 'meter'; meter.name = 'Pedals';
    meter.gatt = { connected: false, connect: async () => { meter.gatt.connected = true; return meter.gatt; }, disconnect: () => { meter.gatt.connected = false; meter.dispatchEvent(new Event('gattserverdisconnected')); }, getPrimaryService: async s => { if (s !== 0x1818) throw new Error('absent'); return { getCharacteristic: async k => k === 0x2a63 ? power : k === 0x2a65 ? feature : Promise.reject(new Error('absent')) }; } };
    // A person's watts: around 260, never the same for long.
    let i = 0;
    // (window.__opQuiet: the meter paired but silent, as one asleep or out of range.)
    setInterval(() => { if (window.__opQuiet) return; const p = new Uint8Array(4); new DataView(p.buffer).setInt16(2, 255 + (i++ * 7) % 13, true); power.emit([...p]); }, 250);
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [meter], requestDevice: async () => meter } });
}

// 2b''. A paired power meter comes back by itself on the next visit (a reload, a link into a ride).
await section('saved setup', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(fakeMeter, 'Saved e2e');
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="meter"]').waitFor();
  await p.goto(`${base}/play?map=${MAP}`);
  await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const power = await p.waitForFunction(() => Number(document.querySelector('.ride-stat-main')?.parentElement?.innerText.match(/POWER\s+(\d+)/)?.[1] ?? 0) > 200, null, { timeout: 10000 }).then(() => true, () => false);
  check('saved setup: a reload into a ride reconnects the paired meter, no trip to Setup', power);
  await ctx.close();
});

// 2b'. A race in one private room between two riders on power meters; a third, signed in on the
// keyboard, is told why it's not theirs and has nothing to join. One category: no tabs.
await section('race field', async () => {
  const a = await racer('Meter e2e'), b = await racer('Pedal e2e');
  // Into a private room from the home page (the app keeps the meter paired), then a 2 km race (less
  // than a lap of the group ride's loop).
  await a.page.click(`.op-rail-row:has-text("${LISTED}")`).catch(() => {});
  await a.page.click('.op-modes [data-mode=group]'); await a.page.click('.op-launch');
  await a.page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const room = `&room=${new URL(a.page.url()).searchParams.get('room')}`, mapA = new URL(a.page.url()).searchParams.get('map');
  await rideOnMeter(b.page, room, mapA);
  // Signed in, on the keyboard: no trainer, no race.
  const keys = await racer('Keys e2e', {}, { meter: false }), k = keys.page;
  await ride(k, room, true, mapA);
  await a.page.keyboard.press('Escape'); await a.page.waitForSelector('.ride-menu');
  await a.page.selectOption('select[aria-label="Race distance"]', { label: '2 km' });
  await a.page.click('.race-setup button:has-text("Start a race")');
  const joined = await b.page.waitForSelector('.race-panel[data-phase=countdown] button:has-text("Join the race")', { timeout: 15000 }).then(el => el.click()).then(() => true, () => false);
  const keyPanel = await k.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 15000 }).then(el => el.innerText(), () => '');
  check('race field: a rider on the keyboard is told races are ridden on a trainer or power meter, with nothing to join', /smart trainer or a power meter/.test(keyPanel) && !/Join the race/i.test(keyPanel), keyPanel.replace(/\s+/g, ' '));
  const racing = await Promise.all([a.page, b.page].map(p => p.waitForSelector('.race-panel[data-phase=racing]', { timeout: 30000 }).then(async el => ({ text: (await el.innerText()).split('\n')[0], cat: await el.getAttribute('data-category') }), () => null)));
  check('race field: one start, both on measured power racing', joined && racing.every(r => r?.cat === 'trainer' && /^RACE · \d+(ST|ND|RD|TH) OF /.test(r.text)), JSON.stringify(racing));
  const results = async p => p.waitForSelector('.race-panel[data-phase=results]', { timeout: 300000 }).then(async el => ({ text: await el.innerText(), tabs: await el.$$eval('.race-categories [role=tab]', t => t.length) }), () => null);
  const [ra, rb] = await Promise.all([results(a.page), results(b.page)]);
  await a.page.screenshot({ path: `${out}race-field.png` });
  check('race field: both placed and verified, one list without category tabs', !!ra && !!rb && /Your numbers are verified/.test(ra.text) && /Your numbers are verified/.test(rb.text) && /Meter e2e/.test(ra.text) && /Pedal e2e/.test(ra.text) && ra.tabs === 0 && !/Keys e2e/.test(ra.text), JSON.stringify({ ra, rb }));
  await a.gone(); await b.gone(); await keys.gone();
  await a.ctx.close(); await b.ctx.close(); await keys.ctx.close();
});

// 2c. Modes on the home page: each starts its ride as chosen, then leaves the address.
await section('modes', async () => {
  const c = await context({ simple: true }), page = await c.newPage();
  // The launch button names the mode once the page has drawn the choice (read at once, it could
  // still show the last one).
  const fromHome = async (mode, choose, expect) => {
    await page.goto(`${base}/`); await page.waitForSelector('.op-modes');
    await page.click(`.op-modes [data-mode=${mode}]`);
    await choose?.();
    await page.waitForFunction(expect => document.querySelector('.op-launch strong')?.textContent === expect, expect, { timeout: 5000 }).catch(() => {});
    const label = await page.$eval('.op-launch strong', el => el.textContent);
    await page.click('.op-launch');
    await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
    return label;
  };
  // A guest: Race says to sign in (races are for accounts; riding one from home: quick race).
  await page.goto(`${base}/`); await page.waitForSelector('.op-modes'); await page.click('.op-modes [data-mode=race]');
  const race = await page.waitForFunction(() => document.querySelector('.op-launch strong')?.textContent === 'SIGN IN TO RACE', null, { timeout: 5000 }).then(() => true, () => false);
  const raceWhy = await page.$eval('.op-mode .op-mode-note', el => el.textContent).catch(() => '');
  check('modes: Race tells a guest races are for riders with an account, its button to sign in', race && /Races are for riders with an account/.test(raceWhy), raceWhy);
  const workout = await fromHome('workout', () => page.click('.op-mode [role=radiogroup][aria-label=Workout] button:has-text("Recovery")'), 'START WORKOUT');
  const panel = await page.waitForSelector('.hud-workout', { timeout: 10000 }).then(el => el.innerText(), () => '');
  check('modes: Workout starts the chosen workout', workout === 'START WORKOUT' && /Recovery 30/i.test(panel), `${workout} · ${panel.replace(/\s+/g, ' ').slice(0, 80)}`);
  // The library: a chip a kind of work, its workouts under it named short, the note how long and how
  // hard; the one picked rides.
  let variants = [], note = '';
  const library = await fromHome('workout', async () => {
    await page.click('.op-mode [role=radiogroup][aria-label=Workout] button:has-text("Threshold")');
    variants = await page.$$eval('.op-mode [role=radiogroup][aria-label=Threshold] button', bs => bs.map(b => b.textContent));
    await page.click('.op-mode [role=radiogroup][aria-label=Threshold] button:has-text("3 × 12")');
    note = await page.$eval('.op-mode .op-mode-note', el => el.textContent);
  }, 'START WORKOUT');
  const threshold = await page.waitForSelector('.hud-workout', { timeout: 10000 }).then(el => el.innerText(), () => '');
  check('workouts: a kind of work, its workouts under it; the one picked rides', library === 'START WORKOUT' && variants.join('|') === '2 × 20|3 × 12|4 × 10|5 × 8|Over-unders|Torque' && /^Three 12-minute blocks at FTP\. 69 min\./.test(note) && /Threshold 3 × 12/.test(threshold), `${variants.join('|')} · ${note.slice(0, 60)} · ${threshold.replace(/\s+/g, ' ').slice(0, 40)}`);
  // A guest: Group says to sign in too (group rides are for accounts), and a friend's group link,
  // opened as a guest, rides alone and says why, offering to sign in.
  await page.goto(`${base}/`); await page.waitForSelector('.op-modes'); await page.click('.op-modes [data-mode=group]');
  const groupGuest = await page.waitForFunction(() => document.querySelector('.op-launch strong')?.textContent === 'SIGN IN TO RIDE TOGETHER', null, { timeout: 5000 }).then(() => true, () => false);
  const groupWhy = await page.$eval('.op-mode .op-mode-note', el => el.textContent).catch(() => '');
  await page.goto(`${base}/play?map=${MAP}&room=grp${roomCode().slice(0, 9)}`); await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const refused = await page.waitForSelector('.hud-needs-account', { timeout: 15000 }).then(el => el.innerText(), () => '');
  check('modes: Group tells a guest group rides are for accounts (its button signs in), and a group link says so in the ride', groupGuest && /Group rides are for riders with an account/.test(groupWhy) && /group rides are for riders with an account/i.test(refused) && /sign in/i.test(refused), `${groupWhy} · ${refused.replace(/\s+/g, ' ')}`);
  // Signed in: Group ride opens a group room (its code marked as one), kept together.
  const member = await racer('Group e2e', {}, { meter: false }), mp = member.page;
  await mp.click('.op-modes [data-mode=group]');
  if (!await mp.isChecked('.op-mode-check input')) await mp.click('.op-mode-check input');
  const group = await mp.waitForFunction(() => document.querySelector('.op-launch strong')?.textContent === 'START GROUP RIDE', null, { timeout: 5000 }).then(() => 'START GROUP RIDE', () => mp.$eval('.op-launch strong', el => el.textContent));
  await mp.click('.op-launch'); await mp.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await mp.waitForTimeout(2500);
  const room = new URL(mp.url()).searchParams.get('room');
  await mp.keyboard.press('Escape'); await mp.waitForSelector('.ride-menu');
  const together = await mp.isChecked('.together-check input').catch(() => false);
  await member.gone(); await member.ctx.close();
  check('modes: Group ride opens a private room, kept together', group === 'START GROUP RIDE' && /^grp[a-z0-9]{9}$/.test(room ?? '') && together, `${group} · room ${room} · together ${together}`);
  // A mode lists only the routes it can be ridden on. Training (a workout, Work me out) needs a training
  // road: of the catalog, the crit, the coast TT, the dune rollers and the long road (routeList.ts, TRAINING_ROAD).
  await page.goto(`${base}/`); await page.waitForSelector('.op-rail-row');
  const titles = Object.fromEntries((await page.evaluate(async () => (await (await fetch('/api/maps')).json()).maps)).map(m => [m.name, m.title]));
  const rail = async mode => { await page.click(`.op-modes [data-mode=${mode}]`); await page.waitForTimeout(200); return page.$$eval('.op-rail-row strong', els => els.map(e => e.textContent)); };
  const training = [titles.harbour_crit, titles.coastline_tt, titles.dune_rollers, titles.long_road].sort();
  const forWorkout = (await rail('workout')).sort(), forCoach = (await rail('coach')).sort(), forFree = await rail('free');
  check('modes: a workout and Work me out list only training roads; a free ride lists them all', JSON.stringify(forWorkout) === JSON.stringify(training) && JSON.stringify(forCoach) === JSON.stringify(training) && forFree.length === Object.keys(titles).length, `workout ${forWorkout.join(', ')} · coach ${forCoach.join(', ')} · free ${forFree.length}/${Object.keys(titles).length}`);
  // A race lists the routes that decide one (catalogRoutes.ts modes): the time-trial coast too (its
  // time trials), not the endurance road or the long days; a group ride every road to ride together,
  // not the 3 km crit.
  const listing = (await page.evaluate(async () => (await (await fetch('/api/maps')).json()).maps));
  const forRace = (await rail('race')).sort(), forGroup = (await rail('group')).sort();
  const made = mode => listing.filter(m => m.modes.includes(mode)).map(m => m.title).sort();
  check('modes: a race lists only race routes, a group ride only group roads', JSON.stringify(forRace) === JSON.stringify(made('race')) && forRace.includes(titles.coastline_tt) && !forRace.includes(titles.tour_of_the_peaks) && JSON.stringify(forGroup) === JSON.stringify(made('group')) && !forGroup.includes(titles.harbour_crit), `race ${forRace.length}: ${forRace.join(', ')} · group ${forGroup.length}`);
  // The route card's numbers are the route chosen, at once (not the last route's while its map
  // loads); MAX GRADE its steepest 100 m up.
  await page.click('.op-modes [data-mode=free]');
  await page.click('.op-rail-row:has-text("Harbour Crit")'); await page.waitForTimeout(800);
  await page.click('.op-rail-row:has-text("Summit Road")');
  const card = await page.$$eval('.op-hero-meta .op-meter', ms => Object.fromEntries(ms.map(m => [m.querySelector('.op-meter-label').textContent, m.querySelector('.op-meter-value').firstChild?.textContent ?? ''])));
  const summit = listing.find(m => m.name === 'summit_road');
  check('modes: the route card shows the chosen route\'s climb and steepest climb at once', card.CLIMB === String(summit.climb) && card['MAX GRADE'] === summit.kickUp.toFixed(1), `${JSON.stringify(card)} · listing ${summit.climb} m, ${summit.kickUp} %`);
  // Chip rows take the arrow keys as a radio group does: → chooses the next chip, the route stays.
  await page.click('.op-modes [data-mode=workout]');
  const kinds = '.op-mode [role=radiogroup][aria-label=Workout]', routeBefore = await page.$eval('.op-display', e => e.textContent);
  await page.focus(`${kinds} button[aria-checked=true]`);
  const kindBefore = await page.$eval(`${kinds} button[aria-checked=true]`, e => e.textContent);
  await page.keyboard.press('ArrowRight');
  const keyed = await page.evaluate(k => ({ kind: document.querySelector(`${k} button[aria-checked=true]`)?.textContent, focused: document.activeElement?.textContent, route: document.querySelector('.op-display')?.textContent }), kinds);
  check('modes: a chip row takes the arrow keys (the next chip chosen and focused), the route left alone', keyed.kind !== kindBefore && keyed.focused === keyed.kind && keyed.route === routeBefore, `${kindBefore} → ${JSON.stringify(keyed)}`);
  // Ghost with no ride of yours yet: nothing to race, so no route and nothing to start (the seeded
  // ghost section races one).
  const ghostRail = await rail('ghost');
  const ghostEmpty = await page.$eval('.op-rail-empty', el => el.textContent).catch(() => ''), ghostOff = await page.$eval('.op-launch', el => el.disabled);
  check('modes: Ghost with no ride of yours yet lists no route and starts nothing', !ghostRail.length && /Ride any route for 5 minutes/.test(ghostEmpty) && ghostOff, `${ghostRail.length} routes · "${ghostEmpty}" · start disabled ${ghostOff}`);
  // On a hilly road the ride menu offers no workout, and says why.
  await page.goto(`${base}/play?map=alpine_loop`); await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.getByRole('tab', { name: 'Workout' }).click();
  const why = await page.textContent('#menu-panel').catch(() => ''), picker = await page.$('select[aria-label=Workout]');
  check('modes: on a hilly road the ride menu offers no workout, and says why', !picker && /Workouts ride on training roads/.test(why) && /climbs \d+(\.\d)? % for 500 m/.test(why), why.replace(/\s+/g, ' ').slice(0, 160));
  await c.close();
});

// The catalog (catalogRoutes.ts): every route on the home page loads with its rider on the road and
// its timed segments painted on it (SegmentPaint); on Summit Road's 8 % the keyboard rider rises
// out of the saddle at the foot of the climb, legs turning slower than on the flat, and its top is
// lined with fans (Crowds).
await section('catalog', async () => {
  const page = await (await context()).newPage();
  await page.goto(`${base}/`);
  const maps = (await page.evaluate(() => fetch('/api/maps').then(r => r.json()))).maps;
  const loaded = [];
  for (const m of maps) {
    await ride(page, '', false, m.name);
    loaded.push(await page.evaluate(m => {
      const api = window.__openpackProfile;
      if (!api) return `${m.name}: no ride`;
      let paint = 0; api.scene().traverse(o => { if (o.name === 'Segment paint') paint++; });
      const at = api.pos();
      return Number.isFinite(at.y) && (paint > 0 || !m.segmentCount) ? '' : `${m.name}: ${paint} paint, y ${at.y}`;
    }, m));
  }
  const bad = loaded.filter(Boolean);
  check('catalog: every listed route rides, its segments painted on the road', maps.length === 13 && bad.length === 0, `${maps.length} routes · ${bad.join(' · ')}`);
  // Route badges (routeBadges.ts): a catalog route ridden whole is ticked in the rail and counted on All routes.
  await page.evaluate(() => localStorage.setItem('op:badges', JSON.stringify({ harbour_crit: Date.now() })));
  await page.goto(`${base}/`); await page.waitForSelector('.op-rail-row');
  const ticked = await page.locator('.op-rail-row:has(.op-rail-num[data-badge]) strong').allInnerTexts();
  // The home ticker counts them and names the shortest still to ride whole (it turns every ~4 s).
  const badgeLine = await page.waitForFunction(() => { const t = document.querySelector('.op-ticker')?.textContent ?? ''; return /^BADGES/.test(t) ? t : null; }, null, { timeout: 30000 }).then(h => h.jsonValue(), () => '');
  check('catalog: the home ticker counts the routes ridden whole and names the next', /1 OF 13 ROUTES RIDDEN WHOLE · NEXT: DUNE ROLLERS, 8\.5 KM/.test(badgeLine), badgeLine);
  await page.goto(`${base}/routes`); await page.waitForSelector('.routes-row');
  const head = await page.locator('.page-head p').innerText(), ticks = await page.locator('.routes-badge').count();
  check('catalog: a route ridden whole is ticked in the rail and counted on All routes', ticked.length === 1 && /harbour crit/i.test(ticked[0]) && ticks === 1 && /1 of 13 ridden whole/.test(head), `${ticked} · ${ticks} · ${head}`);
  // All routes says how much each climbs, as the home page does (not the weather).
  const lines = await page.locator('.routes-pick small').allInnerTexts();
  check('catalog: All routes shows each route\'s climbing', lines.length >= 13 && lines.every(t => /↑ \d[\d,]* m/i.test(t)) && !lines.some(t => /golden hour|clear/i.test(t)), lines.slice(0, 3).join(' | '));
  await page.evaluate(() => localStorage.removeItem('op:badges'));
  // Signed in on another device: the routes the account rode whole tick on the first load, when the
  // account's answer comes after the page is up (held back half a second here).
  const fresh = await (await context()).newPage();
  await fresh.route('**/api/v1/session', r => setTimeout(() => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: {}, progress: {}, routes: [{ map: 'dune_rollers', at: 1, xp: 150 }] } }), 500));
  await fresh.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  await fresh.goto(`${base}/`); await fresh.waitForSelector('.op-rail-row');
  const synced = await fresh.waitForFunction(() => [...document.querySelectorAll('.op-rail-row:has(.op-rail-num[data-badge]) strong')].map(e => e.textContent).join(',') || null, null, { timeout: 8000 }).then(h => h.jsonValue(), () => '');
  check('catalog: signed in on another device, the routes the account rode whole tick on the first load', /Dune Rollers/i.test(synced), synced);
  await fresh.context().close();
  await ride(page, '', false, 'summit_road');
  await page.evaluate(() => window.__openpackProfile.teleport(6000)); await page.waitForTimeout(1500);
  await page.click('body', { position: { x: 640, y: 400 } }); await page.keyboard.down('w');
  await page.waitForTimeout(3000);
  const up = await page.evaluate(() => window.__openpackProfile.riderPose());
  await page.screenshot({ path: `${out}catalog-climb.png` });
  await page.keyboard.up('w');
  check('catalog: on an 8 % climb the keyboard rider stands at the foot, legs slower than on the flat', up?.standing > .8 && up.cadence > 55 && up.cadence < 75, JSON.stringify({ standing: up?.standing, cadence: up?.cadence && Math.round(up.cadence) }));
  // Its top is lined with fans on both sides, standing on the ground beside the road, not on it.
  await page.evaluate(() => window.__openpackProfile.teleport(17700)); await page.waitForTimeout(4000);
  const fans = await page.evaluate(() => {
    const api = window.__openpackProfile, at = api.pos(), m = new (api.scene().matrix.constructor)(), e = m.elements;
    let count = 0, left = 0, right = 0, onRoad = 0, offGround = 0;
    api.scene().traverse(o => {
      if (o.name !== 'Crowd' || !o.isInstancedMesh) return;
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m); count++;
        const side = (e[12] - at.x) * at.dz - (e[14] - at.z) * at.dx; if (side > 0) right++; else left++;
        // Beside the rider (where the road is near straight): at least 5 m off its centre line.
        if (Math.abs((e[12] - at.x) * at.dx + (e[14] - at.z) * at.dz) < 20 && Math.abs(side) < 5) onRoad++;
        const t = api.terrainAt(e[12], e[14]); if (t && Math.abs(e[13] - t.height) > .15) offGround++;
      }
    });
    return { count, left, right, onRoad, offGround };
  });
  await page.screenshot({ path: `${out}catalog-crowd.png` });
  check('catalog: a climb\'s top is lined with fans on both sides, on the ground beside the road', fans.count > 150 && fans.left > 50 && fans.right > 50 && !fans.onRoad && !fans.offGround, JSON.stringify(fans));
  // Its landmarks (setPieceSpots.ts): the town gate it starts through, over the road; the
  // observatory at the summit, laid on the ground beside the finish (not left hidden, not sunk or
  // floating); and its 18 hairpins numbered on the road, down to the top.
  const pieces = await page.waitForFunction(() => {
    const api = window.__openpackProfile, at = api.pos(), out = [];
    api.scene().traverse(o => { if (o.name.startsWith('Set piece')) out.push({ kind: o.name.slice(10), shown: o.visible, dy: +(o.position.y - at.y).toFixed(1) }); });
    return out.some(p => p.kind === 'observatory' && p.shown) ? out : null;
  }, null, { timeout: 20000 }).then(h => h.jsonValue(), () => []);
  const numbers = await page.evaluate(() => { let n = 0; window.__openpackProfile.scene().traverse(o => { if (o.name === 'Segment paint') n++; }); return n; });
  const obs = pieces.find(p => p.kind === 'observatory'), gate = pieces.find(p => p.kind === 'gate');
  // (Paint: its hairpins numbered, the climb's start and end; the kilometres to the top are the grade card's.)
  check('catalog: Summit Road starts through a gate, finishes at an observatory on the ground, and numbers its hairpins', !!gate?.shown && !!obs && Math.abs(obs.dy) < 26 && numbers >= 20, `${JSON.stringify(pieces)} · ${numbers} paint marks`);
  await page.context().close();
  // A summit finish races to the summit: on its Race tab (a signed-in rider's) the finish comes
  // first, and is chosen.
  const signed = await racer('Summit e2e', {}, { meter: false });
  await signed.page.click('.op-rail-row:has-text("Summit Road")');
  await signed.page.click('.op-modes [data-mode=race]');
  const race = await signed.page.$$eval('[aria-label="Race distance"] [role=radio]', els => els.map(e => `${e.getAttribute('aria-checked') === 'true' ? '*' : ''}${e.textContent}`));
  check('catalog: a point-to-point route races to its finish first', /^\*To the finish · 18\.1 km$/.test(race[0] ?? ''), race.join(' | '));
  await signed.gone(); await signed.ctx.close();
});

// 2d. Ghost mode with a best ride saved here (seeded: 7 minutes on this loop at 9 m/s): the home
// page names it, the ride races it, and the next free ride has the rider's own ghost choice back
// (here: ghosts off).
await section('ghost', async () => {
  const c = await context({ simple: true, storage: { 'op:ghost': 'off' } }), page = await c.newPage();
  await page.goto(`${base}/`); await page.waitForSelector('.op-modes');
  const length = await page.evaluate(async map => (await (await fetch('/api/maps')).json()).maps.find(m => m.name === map).length, GHOST_MAP);
  await page.evaluate(async ({ map, length }) => {
    const start = Date.now() - 86_400_000, seconds = 420, v = 9;
    // Ridden on a trainer (your best is a ride on measured power).
    const samples = Array.from({ length: seconds + 1 }, (_, i) => ({ t: start + i * 1000, d: v * i, alt: 0, v, p: 250, src: 't', s: (v * i) % length }));
    const ride = { id: 'e2e-best', map, title: 'Best e2e', samples, events: [{ t: start, kind: 'start' }, { t: start + seconds * 1000, kind: 'stop' }], savedAt: start + seconds * 1000, finished: false, ended: true, s: (v * seconds) % length, routeLength: length, closed: true, stats: { distance: v * seconds, time: seconds, climb: 0, energy: 0, maxSpeed: v, laps: 0, bestLapMs: 0, measured: v * seconds } };
    await new Promise((resolve, reject) => { const r = indexedDB.open('openpack', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('rides')) r.result.createObjectStore('rides', { keyPath: 'id' }); }; r.onsuccess = () => { const tx = r.result.transaction('rides', 'readwrite'); tx.objectStore('rides').put(ride); tx.oncomplete = () => { r.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); }; r.onerror = () => reject(r.error); });
  }, { map: GHOST_MAP, length });
  await page.reload(); await page.waitForSelector('.op-modes');
  await page.click('.op-modes [data-mode=ghost]');
  const note = await page.waitForFunction(() => /Your best here: .* at 32\.4 km\/h/.test(document.querySelector('.op-mode-note')?.textContent ?? ''), null, { timeout: 8000 }).then(() => page.textContent('.op-mode-note'), () => page.textContent('.op-mode-note'));
  await page.click('.op-launch'); await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await page.keyboard.down('KeyW');
  const ghost = await page.waitForFunction(() => [...document.querySelectorAll('.hud-nearby-row span')].some(s => s.textContent.includes('Best ride')), null, { timeout: 15000 }).then(() => true, () => false);
  await page.waitForTimeout(3000); await page.screenshot({ path: `${out}ghost.png` });
  await page.keyboard.up('KeyW');
  check('ghost: the home page names your best here, and the ride races it', /32\.4 km\/h/.test(note) && ghost, `${note} · ghost ${ghost}`);
  // Home in the app (no reload re-reading the choice) and a free ride: your own ghost choice again.
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: /^Home$/ }).click();
  await page.waitForSelector('.op-modes'); await page.click('.op-modes [data-mode=free]');
  await page.click('.op-launch'); await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  const choice = await page.$eval('select[aria-label="Ghost riders"]', el => el.value);
  check('ghost: the next free ride has your own ghost choice back', choice === 'off', choice);
  await c.close();
});

// 2d. Your fitness on an account: a W′ that comes back faster than the usual model (two of the
// rider's interval rides showed it) is one tile, and the note says what counts it; at the usual
// rate, no tile.
await section('fitness', async () => {
  const c = await context({}), page = await c.newPage();
  let rate = 1.6, tsb = -5, change;
  const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const points = [[5, 881], [180, 347], [300, 311], [720, 277], [1200, 266]].map(([s, w], i) => ({ s, w, ride: `r${i}`, at: new Date().toISOString(), start: 0 }));
  // This week's pedalled rides (the weekly goal's): 2 h 10 a minute ago, one last week.
  const week = [{ at: Date.now() - 8 * 864e5, s: 3600 }, { at: Date.now() - 60e3, s: 7800 }];
  await page.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: { rides: 8, movingSeconds: 28800, distanceMeters: 240000, climbMeters: 1800, energyKilojoules: 5600 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 3, bestStreak: 3, badges: [] }, week } }));
  await page.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  await page.route('**/api/v1/me/rides?**', r => r.fulfill({ json: { rides: [], uploads: {} } }));
  await page.route('**/api/v1/me/fitness**', r => r.fulfill({ json: { rides: 8, curve90: points, curveAll: points,
    model: { cp: 250, wPrime: 20000, pmax: 1000, ...(rate === 1 ? { pmaxFitted: false } : {}), eftp: 262, eftpHalf: 9, cpSee: 2, wPrimeSee: 800, cpSeePct: .8, wPrimeSeePct: 4, ok: true, points },
    recovery: { r: rate, rides: 3, bounds: [1.7, rate, 1.1] },
    durability: rate > 1 ? { best: [{ after: 0, s: 300, w: 320 }, { after: 0, s: 1200, w: 270 }, { after: 10, s: 300, w: 296 }, { after: 10, s: 1200, w: 255 }, { after: 20, s: 300, w: 296 }].map(b => ({ ...b, ride: 'r1', at: 0 })), reached: { 10: 4, 20: 1 } } : { best: [{ after: 0, s: 300, w: 320, ride: 'r1', at: 0 }], reached: {} },
    ...(rate === 0 ? { noLoad: 3 } : {}),
    ...(rate > 1 ? { loadFrom: { model: 1, hr: 2 } } : {}),
    ...(change ? { change } : {}),
    riding: { rides: 2, movingS: 2374, mix: { easy: 1520, steady: 690, hard: 164, from: 'power' }, cadence: 75, ef: rate > 1 ? 0.97 : 0, efRides: 1, efBefore: rate > 1 ? 0.92 : 0, hrSeen: 179 },
    // Fitness rising: 34.25 six weeks ago, 44.75 today (up 31 %).
    pmc: Array.from({ length: 60 }, (_, i) => rate === 0 ? { day: day(59 - i), tss: 0, ctl: 0, atl: 0, tsb: 0, ramp: 0 } : { day: day(59 - i), tss: i % 2 ? 60 : 0, ctl: 30 + i / 4, atl: 45, tsb, ramp: 1 }) } }));
  // The window: three numbers on top, the fitness chart and the power profile with the card's four
  // bests; the model's numbers (Model details) and how you ride, durability (More) closed until asked for.
  const tile = async () => {
    await page.goto(`${base}/profile/rides`);
    await page.click('.fitness-strip button', { timeout: 15000 });
    await page.waitForSelector('.fitness-dialog .ride-hero');
    const layout = await page.$eval('.fitness-dialog .setup-dialog-body', b => ({ top: [...b.firstElementChild.children].map(d => d.textContent).join('|'), h3: [...b.querySelectorAll(':scope > h3')].map(h => h.firstChild.textContent),
      bests: [...b.querySelectorAll(':scope > .ride-hero')].slice(1).map(r => [...r.children].map(d => d.textContent).join('|')).join(''), closed: [...b.querySelectorAll(':scope > details')].map(d => `${d.querySelector('summary').textContent}${d.open ? ' open' : ''}`) }));
    await page.locator('.fitness-dialog summary', { hasText: 'Model details' }).click();
    await page.locator('.fitness-dialog summary', { hasText: /^More$/ }).click();
    await page.waitForSelector('.analysis-model');
    return page.evaluate(layout => ({ layout, tile: document.querySelector('.analysis-model [data-recovery]')?.textContent ?? '', note: document.querySelector('.analysis-model ~ .ride-detail-note:not(.fitness-ftp)')?.textContent ?? '',
      ftp: document.querySelector('.analysis-model [data-ftp]')?.textContent ?? '', offer: document.querySelector('.fitness-ftp')?.textContent ?? '', tiles: document.querySelector('.analysis-model')?.textContent ?? '',
      durable: [...document.querySelectorAll('.analysis-durability div')].map(d => d.textContent), durableNote: document.querySelector('.analysis-durability + .ride-detail-note, h3 + .ride-detail-note:last-child')?.textContent ?? '' }), layout);
  };
  const fast = await tile();
  check('fitness: on top the estimated FTP, form in a word and fitness\'s six weeks in one number (no fatigue or ramp tiles); the fitness chart, the power profile with the card\'s four bests; the model and the rest closed', fast.layout.top === 'Est. FTP262W|FormSteady|Fitness · 6 weeks▲ 31%' && fast.layout.h3.join('|') === 'Fitness, fatigue, form|Power profile' && fast.layout.bests === '1 min—|5 min311W|20 min266W|1 h—' && fast.layout.closed.join('|') === 'Model details|More', JSON.stringify(fast.layout));
  await page.locator('.analysis-model').screenshot({ path: `${out}fitness-recovery.png` });
  check('fitness: W′ back faster than the usual model is one tile, and the note says how it was found', fast.tile === 'W′ back1.6×usual rate' && /1\.6× as fast as the usual model \(Skiba's\) has it, from 3 of your rides that ran it low/.test(fast.note), JSON.stringify(fast));
  await page.locator('.analysis-durability').screenshot({ path: `${out}fitness-durability.png` });
  check('fitness: durability is the best 5 and 20 min after 10 and 20 kJ/kg against the best fresh (one effort past both said once, from 20), and how many rides got there', fast.durable.join('|') === '20 min · 10 kJ/kg255W · 94 %|5 min · 20 kJ/kg296W · 93 %' && /From 4 rides past 10 kJ\/kg \(1 past 20\)/.test(fast.durableNote), JSON.stringify({ durable: fast.durable, note: fast.durableNote }));
  // FTP from the model, and with none set, one tap to use it; the window says it took.
  check('fitness: the model\'s FTP is a tile with its interval, and with no FTP set the window offers it', fast.ftp === 'FTP262W ± 9' && fast.offer === "You haven't set your FTP: your rides put it at 262 W. Use 262 W" && /FTP is 95 % of the model's 20-minute power/.test(fast.note), JSON.stringify({ ftp: fast.ftp, offer: fast.offer }));
  await page.click('.fitness-ftp button');
  const took = { text: await page.locator('.fitness-ftp').innerText(), stored: await page.evaluate(() => localStorage.getItem('op:ftp')) };
  check('fitness: Use sets the FTP and says what follows it', took.stored === '262' && /FTP set to 262 W: workouts, zones and training load use it from now on/.test(took.text), JSON.stringify(took));
  rate = 1;
  const usual = await tile();
  check('fitness: an FTP inside the model\'s interval, no offer', usual.ftp === 'FTP262W ± 9' && usual.offer === '', JSON.stringify({ ftp: usual.ftp, offer: usual.offer }));
  check('fitness: a sprint fitted is a tile; with none fitted (ERG intervals alone), none claimed', /Sprint1000W/.test(fast.tiles) && !/Sprint/.test(usual.tiles), `${fast.tiles} | ${usual.tiles}`);
  check('fitness: no ride past 10 kJ/kg, no durability tiles, one line on what to ride', usual.durable.length === 0 && /ride past 10 kJ of work per kilogram/.test(usual.durableNote), JSON.stringify({ durable: usual.durable, note: usual.durableNote }));
  // The strip in the Rides tab's card: the FTP the routes, workouts and Ride Lab use (with none set, the
  // model's, labelled an estimate; critical power's six weeks beside it, past the fits' error) and
  // form in a word, no fitness, fatigue or CP numbers; beside it the weekly goal's week (the account's
  // pedalled rides: 2 h 10 in one, last week's not). With the longest label and word the card fits a
  // phone and a desktop, every label and number whole (none cut to "FITN…" or "FORM · STE…").
  tsb = -20; change = { since: Date.now() - 42 * 864e5, cp: { from: 238.4, to: 250.2, beyond: true }, wPrime: { from: 19000, to: 20000, beyond: false } };
  await page.evaluate(() => localStorage.removeItem('op:ftp'));
  const cut = [], tops = []; let said = {}, weekCell = '';
  const strip = () => page.$eval('.fitness-strip', s => ({ text: s.textContent, label: s.querySelector('button')?.getAttribute('aria-label') })).catch(() => ({}));
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 }); await page.goto(`${base}/profile/rides`);
    // (Measured in the faces drawn: Bebas for the word.)
    cut.push(...await page.waitForSelector('.fitness-open', { timeout: 15000 }).then(() => page.evaluate(() => document.fonts.ready.then(() => 0))).then(() => page.$$eval('.fitness-open i, .fitness-open b, .rides-week dt, .rides-week dd', els => els.filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent)), () => ['no strip']).then(l => l.map(t => `${width}: ${t}`)));
    said = await strip(); weekCell = await page.$eval('.rides-week', w => w.textContent).catch(() => '');
    // The window's top row with the longest word: whole; a phone's two and one under them, a desktop's one row.
    await page.click('.fitness-strip button'); await page.waitForSelector('.fitness-dialog .ride-hero');
    tops.push(await page.$eval('.fitness-dialog .ride-hero', r => ({ text: [...r.children].map(d => d.textContent).join('|'), cut: [...r.querySelectorAll('dt, dd')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent), rows: new Set([...r.children].map(d => Math.round(d.getBoundingClientRect().top))).size })).then(t => ({ width, ...t })));
    await page.keyboard.press('Escape'); await page.waitForSelector('.fitness-dialog', { state: 'detached' });
  }
  await page.locator('.rides-card').screenshot({ path: `${out}rides-card.png` }).catch(() => {});
  // An FTP set: the strip's is that one, not the model's.
  await page.evaluate(() => localStorage.setItem('op:ftp', '230')); await page.goto(`${base}/profile/rides`);
  const setFtp = await page.waitForSelector('.fitness-strip', { timeout: 15000 }).then(strip, () => ({}));
  await page.evaluate(() => localStorage.removeItem('op:ftp'));
  tsb = -5; change = undefined;
  await page.setViewportSize({ width: 1280, height: 800 });
  check('fitness: with no FTP set the strip is the model\'s, labelled an estimate, and form in a word, no fitness, fatigue or CP, and no arrow (the six weeks\' change is critical power\'s)', said.text === 'Est. FTP262WFormTraining hard▸' && said.label === 'Your fitness: estimated FTP 262 W, form Training hard', JSON.stringify(said));
  check('fitness: with an FTP set the strip is the one set (as the routes, workouts and Ride Lab have it), not the model\'s', setFtp.text === 'FTP230WFormTraining hard▸' && setFtp.label === 'Your fitness: FTP 230 W, form Training hard', JSON.stringify(setFtp));
  check('your rides: the card\'s week is the weekly goal\'s, the account\'s pedalled rides (one of 2 h 10; last week\'s not)', weekCell === 'This week · 1 ride2h 10', weekCell);
  check('fitness: the card fits a phone and a desktop, every label whole', cut.length === 0, JSON.stringify(cut));
  check('fitness: the window\'s three numbers fit a phone (two, the third under them) and a desktop (one row), every label whole', tops.length === 2 && tops.every(t => t.text === 'Est. FTP262W|FormTraining hard|Fitness · 6 weeks▲ 31%' && !t.cut.length) && tops[0].rows === 2 && tops[1].rows === 1, JSON.stringify(tops));
  // Rides with power but no FTP set: no fitness, fatigue and form of 0, the strip says what's missing.
  rate = 0;
  await page.goto(`${base}/profile/rides`);
  const stripText = await page.waitForSelector('.fitness-strip', { timeout: 15000 }).then(el => el.innerText(), () => '');
  check('fitness: power rides without an FTP show no load of 0 (no form), the strip the model\'s FTP as an estimate', !/FATIGUE|FORM/i.test(stripText) && /^EST\. FTP\s*262\s*W\s*▸$/i.test(stripText.trim()), stripText.replace(/\s+/g, ' '));
  // Its window: no chart, so no chart's key either; what's missing said.
  await page.click('.fitness-strip button'); await page.waitForSelector('.fitness-dialog');
  const load = await page.$eval('.fitness-dialog h3', h => ({ keys: h.querySelectorAll('.ride-detail-key').length, note: h.nextElementSibling?.textContent ?? '', top: [...document.querySelector('.fitness-dialog .ride-hero').children].map(d => d.textContent).join('|') }));
  check('fitness: without an FTP the load section has no chart key, only what to set', load.keys === 0 && /^Training load needs your FTP/.test(load.note), JSON.stringify(load));
  check('fitness: without a load the top is the FTP alone (no form or fitness of 0)', load.top === 'Est. FTP262W', load.top);
  // On a phone that one spans the row, not half of it beside an empty cell.
  await page.setViewportSize({ width: 390, height: 844 });
  const alone = await page.$eval('.fitness-dialog .ride-hero', r => Math.round(r.firstElementChild.getBoundingClientRect().width / r.getBoundingClientRect().width * 100)).catch(() => 0);
  await page.setViewportSize({ width: 1280, height: 800 });
  check('fitness: on a phone the FTP alone spans the row', alone >= 95, `${alone} % of the row`);
  check('fitness: at the usual rate, no tile and nothing said', usual.tile === '' && !/as fast as the usual/.test(usual.note), JSON.stringify(usual));
  // From the home: Your fitness beside Rider & bike opens the window itself (signed in).
  rate = 1.6;
  await page.goto(`${base}/`);
  await page.locator('.op-secondary-row button', { hasText: 'YOUR FITNESS' }).click();
  const fromHome = await page.waitForSelector('.fitness-dialog', { timeout: 15000 }).then(() => page.url(), () => '');
  check('fitness: on the home, Your fitness opens the window (no hunting under Rides)', /\/profile\/rides$/.test(fromHome), fromHome || 'no window');
  await page.keyboard.press('Escape');
  // How you ride, from all the rides: tiles where rides gave them, the mix in words, and the highest
  // heart rate seen offered as the max heart-rate zones need (none set).
  rate = 1.6;
  await page.goto(`${base}/profile/rides`); await page.click('.fitness-strip button', { timeout: 15000 });
  await page.locator('.fitness-dialog summary', { hasText: /^More$/ }).click();
  await page.waitForSelector('.analysis-riding');
  const riding = await page.evaluate(() => ({ tiles: [...document.querySelectorAll('.analysis-riding div')].map(d => d.textContent), note: document.querySelector('.analysis-riding + .ride-detail-note')?.textContent ?? '', offer: document.querySelector('.fitness-hrmax')?.textContent ?? '' }));
  check('fitness: how you ride is its rides, time, cadence and power per beat (and its change), the mix in words, max heart rate offered from the rides', riding.tiles.join('|') === 'Rides220 min each|Riding time0.7h|Cadence75rpm|Power per beat0.97W/bpm · +5 %' && /^64 % of your riding easy, 29 % steady, 7 % hard \(by power/.test(riding.note) && riding.offer === 'Heart-rate zones need your max heart rate: yours has reached 179 bpm. Use 179 bpm', JSON.stringify(riding));
  await page.locator('.fitness-hrmax button').click();
  const hrSet = { stored: await page.evaluate(() => localStorage.getItem('op:hrMax')), said: await page.locator('.fitness-hrmax').innerText().catch(() => '') };
  const loadNote = await page.evaluate(() => [...document.querySelectorAll('.fitness-dialog .ride-detail-note')].map(p => p.textContent).find(t => /TSS:/.test(t)) ?? '');
  check('fitness: rides with no FTP set say where their load came from (the model\'s FTP, the heart)', /With no FTP set for them, 1 ride from your power model's FTP and 2 rides from your heart rate \(against 90 % of the max you set\) got their load that way\./.test(loadNote), loadNote.slice(-160));
  check('fitness: Use sets the max heart rate and says what it gives', hrSet.stored === '179' && /rides from now on get heart-rate zones/.test(hrSet.said), JSON.stringify(hrSet));
  // The weekly goal: this week's pedalled time (not last week's), a goal from chips, the bar; then
  // the home opens on it, with the streak.
  const weekNote = () => page.evaluate(() => [...document.querySelectorAll('.fitness-dialog .ride-detail-note')].map(p => p.textContent).find(t => /keyboard's don't/.test(t)) ?? '');
  const noGoal = await weekNote();
  await page.getByRole('radiogroup', { name: 'Weekly goal' }).getByRole('radio', { name: '4 h' }).click();
  const goalSet = { note: await weekNote(), bar: await page.$eval('.week-goal-bar', b => b.getAttribute('aria-valuenow')).catch(() => null), stored: await page.evaluate(() => localStorage.getItem('op:weekGoal')) };
  check('weekly goal: this week\'s pedalled time, a goal from chips, the bar and the time to go', noGoal === "2 h 10 ridden. Rides on a trainer, a power meter or outdoors count; the keyboard's don't. Pick a goal to ride for:" && goalSet.note.startsWith('2 h 10 of 4 h · 1 h 50 to go. Rides on a trainer, a power meter or outdoors count') && goalSet.bar === '7800' && goalSet.stored === '4', JSON.stringify({ noGoal: noGoal.slice(0, 40), ...goalSet }));
  await page.keyboard.press('Escape');
  await page.goto(`${base}/`);
  const ticker = await page.waitForSelector('.op-ticker', { timeout: 10000 }).then(el => el.innerText(), () => '');
  check('weekly goal: the home opens on the week against it, with the streak', /^WEEK\s+2 H 10 OF 4 H · 1 H 50 TO GO · 3-WEEK STREAK$/.test(ticker.trim()), ticker.replace(/\s+/g, ' '));
  // Ask your rides (paid): FTP is asked of the model, with its ± as the window has it.
  await page.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: { ask: true }, totals: { rides: 8, movingSeconds: 28800, distanceMeters: 240000, climbMeters: 1800, energyKilojoules: 5600 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 1, bestStreak: 2, badges: [] } } }));
  await page.route('**/api/v1/me/ask', r => r.fulfill({ json: { query: { kind: 'fitness', metric: 'ftp' }, answer: { value: 262, unit: 'W', se: 9 } } }));
  rate = 1;
  await page.goto(`${base}/profile/rides`); await page.click('.fitness-strip button', { timeout: 15000 });
  await page.fill('input[aria-label="Ask your rides"]', "what's my FTP"); await page.press('input[aria-label="Ask your rides"]', 'Enter');
  const asked = await page.waitForSelector('.ask-answer', { timeout: 8000 }).then(el => el.innerText(), () => '');
  check('fitness: Ask "what\'s my FTP" answers the model\'s FTP with its ±, said where it is from', /^262\s*W ± 9/.test(asked) && /FTP, from your model \(95 % of its 20 minutes\)/.test(asked), asked.replace(/\s+/g, ' '));
  // How you ride, asked: the easy share, the rest beside it.
  await page.route('**/api/v1/me/ask', r => r.fulfill({ json: { query: { kind: 'riding', metric: 'intensity' }, answer: { value: 64, unit: '%', rides: 2, mix: { easy: 1520, steady: 690, hard: 164, from: 'power' } } } }));
  await page.fill('input[aria-label="Ask your rides"]', 'how hard do I ride'); await page.press('input[aria-label="Ask your rides"]', 'Enter');
  const hard = await page.waitForFunction(() => /easy, of your riding/i.test(document.querySelector('.ask-answer')?.textContent ?? ''), null, { timeout: 8000 }).then(() => page.$eval('.ask-answer', e => e.innerText), () => '');
  check('fitness: Ask "how hard do I ride" answers from how you ride: the easy share, steady and hard beside it', /^64\s*%/.test(hard) && /Easy, of your riding in the last 6 weeks · 29 % steady · 7 % hard/.test(hard), hard.replace(/\s+/g, ' '));
  await c.close();
});

// 2d'. A saved ride's page (Your rides → Details): its numbers from its own seconds (four on top, the
// rest in More numbers), its one graph and the metric over the height, the power curve and the zones;
// it fits a phone.
await section('ride page', async () => {
  const c = await context({ storage: { 'op:ftp': '250' } }), page = await c.newPage();
  await page.goto(`${base}/profile/rides`);
  await page.evaluate(async () => {
    // 20 min: 10 at 150 W, 5 at 300 W, 5 at 150 W; heart rate and cadence too.
    const start = Date.now() - 3_600_000, samples = [];
    for (let i = 0, d = 0; i < 1200; i++, d += 9) { const p = i >= 600 && i < 900 ? 300 : 150; samples.push({ t: start + i * 1000, d, alt: 20 + 10 * Math.sin(d / 900), v: 9, p, c: 88, hr: 110 + p / 5 }); }
    // Two laps of its sprint: the second a personal record; the climb once, its 3rd best.
    const efforts = [{ id: 'back_sprint', name: 'Back-Stretch Sprint', kind: 'sprint', ms: 61_200, rank: 2, at: start + 300_000 }, { id: 'back_sprint', name: 'Back-Stretch Sprint', kind: 'sprint', ms: 58_400, rank: 1, at: start + 900_000 }, { id: 'kom', name: 'Dune Kick', kind: 'kom', ms: 95_000, rank: 3, at: start + 600_000 }];
    const ride = { id: 'e2e-ride-page', map: 'desert_oval', title: 'Ride page e2e', samples, efforts, events: [{ t: start, kind: 'start' }, { t: start + 1_199_000, kind: 'stop' }], savedAt: start + 1_200_000, finished: false, ended: true, s: 0, routeLength: 1400, closed: true, stats: { distance: 10_791, time: 1200, climb: 60, energy: 0, maxSpeed: 9, laps: 7, bestLapMs: 0 } };
    await new Promise((resolve, reject) => { const r = indexedDB.open('openpack', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('rides')) r.result.createObjectStore('rides', { keyPath: 'id' }); }; r.onsuccess = () => { const tx = r.result.transaction('rides', 'readwrite'); tx.objectStore('rides').put(ride); tx.oncomplete = () => { r.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); }; r.onerror = () => reject(r.error); });
  });
  await page.reload();
  // Best power in the card on top of the tab: a minute to an hour from the rides kept here (20 min of
  // riding: no hour yet), each opening its ride.
  const bests = await page.waitForSelector('.rides-best', { timeout: 10000 }).then(() => page.$$eval('.rides-best button', bs => bs.map(b => b.innerText.replace(/\s+/g, ' ').trim()).join(' | ')), () => '');
  check('your rides: best power, a minute to an hour, from the rides kept here', bests === '1 MIN 300W | 5 MIN 300W | 20 MIN 188W | 1 H —', bests);
  // Under a guest's sign-in line with room to breathe; a guest's card has no FTP or form (no account to
  // read), and no week: the weekly goal's is the account's (this ride kept here is not in one).
  const gap = await page.evaluate(() => ({ px: Math.round(document.querySelector('.rides-card').getBoundingClientRect().top - document.querySelector('.ride-history-note').getBoundingClientRect().bottom), strip: !!document.querySelector('.fitness-strip'), week: !!document.querySelector('.rides-week') }));
  check('your rides: the card sits 18 px under the sign-in line, not on it; a guest\'s has no FTP, form or week', gap.px >= 18 && !gap.strip && !gap.week, JSON.stringify(gap));
  await page.getByRole('button', { name: '5 min: 300 W, open its ride' }).click();
  const fromBest = await page.waitForSelector('.ride-detail h2', { timeout: 5000 }).then(h => h.innerText(), () => '');
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-detail', { state: 'detached' });
  check('your rides: a best opens the ride it came from', /Ride page e2e/i.test(fromBest), fromBest);
  await page.getByRole('button', { name: 'Details of Ride page e2e' }).click();
  await page.waitForSelector('.ride-detail');
  // Its graphs are drawn once the box is measured (a frame or two after it opens).
  await page.waitForFunction(() => [...document.querySelectorAll('.ride-detail canvas')].every(cv => cv.width !== 300), null, { timeout: 5000 }).catch(() => {});
  // Four numbers on top, the rest closed in More numbers; one graph, the metric over the height chosen
  // from chips (the ride's own: Power first), the numbers under the pointer.
  const top = await page.evaluate(() => ({ hero: [...document.querySelector('.ride-detail .ride-hero').children].map(d => d.textContent).join('|'), closed: [...document.querySelectorAll('.ride-detail details')].map(d => `${d.querySelector('summary').textContent}${d.open ? ' open' : ''}`).join('|'),
    graphs: document.querySelectorAll('.ride-detail-graph canvas').length, chips: [...document.querySelectorAll('.ride-detail [role=radiogroup][aria-label=Graph] [role=radio]')].map(b => `${b.getAttribute('aria-label')}${b.getAttribute('aria-checked') === 'true' ? '*' : ''}`).join('|') }));
  check('ride page: four numbers on top (distance, time, climb, average power), the rest closed in More numbers; one graph, Power over the height first, of the metrics it has', top.hero === 'Distance10.8km|Time20:00|Climb60m|Avg power188W' && top.closed === 'More numbers' && top.graphs === 1 && top.chips === 'Power*|Heart rate|Cadence|Speed', JSON.stringify(top));
  // (A frame or two for the chip's redraw.)
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const drawn = () => frames().then(() => page.$eval('.ride-detail-graph canvas', cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 3]) % 1e9; return { label: cv.getAttribute('aria-label'), h }; }));
  const asPower = await drawn();
  await page.getByRole('radiogroup', { name: 'Graph' }).getByRole('radio', { name: 'Heart rate' }).click();
  const asHeart = await drawn();
  await page.hover('.ride-detail-graph canvas'); await frames();
  const read = await page.$$eval('.ride-detail h3', hs => hs.find(h => h.firstChild?.textContent === 'The ride')?.querySelector('span')?.textContent ?? '');
  check('ride page: a chip puts its metric over the height, and the pointer reads it', asPower.label === 'The ride over its distance: height and power' && asHeart.label === 'The ride over its distance: height and heart rate' && asPower.h !== asHeart.h && /^\d+\.\d km · \d+ m · \d+ bpm$/.test(read), JSON.stringify({ asPower: asPower.label, asHeart: asHeart.label, same: asPower.h === asHeart.h, read }));
  await page.locator('.ride-detail summary', { hasText: 'More numbers' }).click();
  const shown = await page.evaluate(() => {
    const stat = label => [...document.querySelectorAll('.ride-detail-stats div')].find(d => d.querySelector('dt')?.textContent === label)?.querySelector('dd')?.textContent;
    const inked = cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; };
    return { avg: stat('Avg power'), np: stat('Normalized'), load: stat('IF · TSS'), five: [...document.querySelectorAll('.ride-detail-best li')].find(li => li.textContent.startsWith('5 min'))?.textContent, zones: [...document.querySelectorAll('.ride-detail-zones b')].map(b => b.textContent), graph: inked(document.querySelector('.ride-detail-graph canvas')), curve: inked(document.querySelector('.ride-detail-curve canvas')) };
  });
  await page.screenshot({ path: `${out}ride-page.png` });
  const segments = await page.$$eval('.ride-detail [aria-label=Segments] li', els => els.map(e => e.textContent));
  check('ride page: its segments, each once, best time and medal', JSON.stringify(segments) === JSON.stringify(['Back-Stretch Sprint ×20:58.4PR', 'Dune Kick1:35.03rd']), JSON.stringify(segments));
  // 15 min at 150 W and 5 at 300 W: 188 W on average; 5 min held at 300 W; Z2 15:00, Z5 5:00 at FTP 250
  // (120 % is the top of Z5, as Ride Lab and Coggan's table count it).
  check('ride page: its numbers from its own seconds (Normalized and IF · TSS in More numbers), the graph and the power curve drawn, time in zones', shown.avg === '188W' && /^5 min300 W/.test(shown.five ?? '') && shown.zones[1] === '15:00' && shown.zones[4] === '5:00' && shown.graph > 2000 && shown.curve > 500 && !!shown.np && !!shown.load, JSON.stringify(shown));
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
  check('ride page: fits a phone', await page.$eval('.ride-detail .setup-dialog-body', el => el.scrollWidth <= el.clientWidth));
  // A phone: the four numbers two by two, the graph's chips on one line.
  const phone = await page.evaluate(() => ({ hero: new Set([...document.querySelector('.ride-detail .ride-hero').children].map(d => Math.round(d.getBoundingClientRect().top))).size, chips: new Set([...document.querySelectorAll('.ride-metrics [role=radio]')].map(b => Math.round(b.getBoundingClientRect().top))).size, cut: [...document.querySelectorAll('.ride-detail .ride-hero dt, .ride-detail .ride-hero dd')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent) }));
  check('ride page: on a phone the four numbers two by two, whole, and the graph\'s chips on one line', phone.hero === 2 && phone.chips === 1 && !phone.cut.length, JSON.stringify(phone));
  await page.keyboard.press('Escape');
  check('ride page: Escape closes it', await page.waitForSelector('.ride-detail', { state: 'detached', timeout: 3000 }).then(() => true, () => false));
  // Signed in, the ride on the account (no fitness, no analysis there yet): a best opens the
  // account's analysis as its row does, and a ride on the account offers no delete, there or on its
  // page here (it would take only this browser's copy).
  await page.route('**/api/v1/me/**', r => r.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No such endpoint.' } } }));
  await page.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: { rides: 8, movingSeconds: 28800, distanceMeters: 240000, climbMeters: 1800, energyKilojoules: 5600 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 1, bestStreak: 2, badges: [] } } }));
  await page.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  // (And one from another device, yesterday at noon: not kept here.)
  const noonYesterday = new Date(); noonYesterday.setHours(12, 0, 0, 0); noonYesterday.setDate(noonYesterday.getDate() - 1);
  await page.route('**/api/v1/me/rides?**', r => r.fulfill({ json: { rides: [{ id: 'srv-ride-page', clientId: 'e2e-ride-page', startedAt: Date.now() - 3_600_000, routeName: 'Ride page e2e', distanceMeters: 10_800, movingSeconds: 1200 }, { id: 'srv-elsewhere', clientId: 'other-device', startedAt: noonYesterday.getTime(), routeName: 'Other device e2e', distanceMeters: 21_000, movingSeconds: 2400 }], uploads: {} } }));
  await page.setViewportSize({ width: 1280, height: 860 }); await page.reload();
  await page.waitForSelector('.rides-what[aria-label^="Analysis of Ride page e2e"]', { timeout: 10000 }).catch(() => {});
  // One list by day: the account's ride from another device in its day (Yesterday) with the rest, newest
  // first, no list of its own; the ride kept here and on the account once.
  const listed = await page.$$eval('.rides-day', ds => ds.map(d => ({ day: d.querySelector('h2')?.textContent, rides: [...d.querySelectorAll('.rides-what strong')].map(s => s.textContent) })));
  const order = listed.flatMap(d => d.rides);
  check('your rides, signed in: a ride on the account only is listed under its day with the rest, newest first, no separate list; a ride in both once', listed.some(d => d.day === 'Yesterday' && d.rides.includes('Other device e2e')) && !listed.some(d => /on your account/i.test(d.day)) && order.filter(t => t === 'Ride page e2e').length === 1 && order.indexOf('Ride page e2e') < order.indexOf('Other device e2e'), JSON.stringify(listed));
  await page.getByRole('button', { name: '5 min: 300 W, open its ride' }).click();
  const analysis = await page.waitForSelector('.ride-analysis', { timeout: 5000 }).then(() => true, () => false);
  const actions = () => page.$$eval('.ride-detail-actions button', bs => bs.map(b => b.textContent.trim()).join(' '));
  const there = await actions();
  await page.getByRole('button', { name: 'Open its page in this browser ▸' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForSelector('.ride-detail:not(.ride-analysis)', { timeout: 5000 }).catch(() => {});
  const here = await actions();
  check('your rides, signed in: a best opens the account\'s analysis as its row does; a ride on the account offers no delete', analysis && there === '.FIT' && here === '.FIT', `${analysis} · ${there || '-'} · ${here || '-'}`);
  // The account's analysis of a ride, as the page here: four numbers on top, the rest closed in More
  // numbers; one graph (the analysis has no cadence: Power, heart rate, speed); where the energy went,
  // W′ and the data's quality closed in More at the end.
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-detail', { state: 'detached' }).catch(() => {});
  const n = 40, series = { d: Array.from({ length: n }, (_, i) => i * 525), alt: Array.from({ length: n }, (_, i) => 20 + 10 * Math.sin(i / 6)), p: Array.from({ length: n }, (_, i) => 180 + i % 8 * 6), hr: Array(n).fill(140), v: Array(n).fill(8.75), wbal: Array(n).fill(null), draft: Array(n).fill(0) };
  await page.route('**/api/v1/me/rides/srv-elsewhere/analysis', r => r.fulfill({ json: { version: 1, summary: { elapsedS: 2400, movingS: 2400, distanceM: 21_000, climbM: 120, avgSpeed: 8.75, maxSpeed: 14, power: { source: 'measured', avg: 201, np: 210, max: 420, kj: 482, wkg: 2.8, if: .84, tss: 47, ftp: 250, ftpSource: 'set' }, hr: { avg: 140, max: 171 } },
    zones: {}, energy: { pedal: 482, drivetrain: 10, aero: 380, draftSaved: 0, rolling: 62, gravityUp: 30, gravityDown: 28, kinetic: 0, residual: 0, residualPct: 0, draftTimePct: 0, draftShareOfAeroPct: 0 }, climbs: [], series, quality: { samples: 2400, gapSeconds: 0, powerDropoutSeconds: 0, spikesFixed: 0, hrDropoutSeconds: 0 } } }));
  await page.locator('.rides-what[aria-label^="Analysis of Other device e2e"]').click();
  const account = await page.waitForSelector('.ride-analysis .ride-hero', { timeout: 8000 }).then(() => page.evaluate(() => ({ hero: [...document.querySelector('.ride-analysis .ride-hero').children].map(d => d.textContent).join('|'), closed: [...document.querySelectorAll('.ride-analysis details')].map(d => `${d.querySelector('summary').textContent}${d.open ? ' open' : ''}`).join('|'),
    graphs: document.querySelectorAll('.ride-analysis .ride-detail-graph canvas').length, chips: [...document.querySelectorAll('.ride-analysis [role=radiogroup][aria-label=Graph] [role=radio]')].map(b => `${b.getAttribute('aria-label')}${b.getAttribute('aria-checked') === 'true' ? '*' : ''}`).join('|'), np: [...document.querySelectorAll('.ride-analysis .ride-detail-stats div')].find(d => d.querySelector('dt')?.textContent === 'Normalized')?.querySelector('dd')?.textContent ?? '' })), () => ({}));
  check('ride analysis: as the page here, four numbers on top and the rest in More numbers, one graph (Power first), where the energy went and the rest closed in More', account.hero === 'Distance21.0km|Time40:00|Climb120m|Avg power201W' && account.closed === 'More numbers|More' && account.graphs === 1 && account.chips === 'Power*|Heart rate|Speed' && account.np === '210W', JSON.stringify(account));
  await c.close();
});

// 2e. A workout chosen on the home page, ridden on a smart trainer: its first target goes to the
// trainer in ERG (Recovery 30: 50 % of the 200 W FTP).

// A trainer that shifts by itself (a Zwift Hub): paired as any, it says so; in smart gears the ride
// opens its Zwift session and sends it the road and the gear, no ERG target; a shift is the gear.
await section('zwift hub', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(() => { window.__simZwiftHub = true; });
  await ctx.addInitScript(simulatedTrainer);
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await p.getByRole('button', { name: /Pair trainer control$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  const listed = await p.locator('[data-device-id="trainer"]').innerText();
  await p.getByLabel('Resistance mode', { exact: true }).selectOption('gears');
  await p.screenshot({ path: `${out}zwift-hub.png` });
  await p.keyboard.press('Escape');
  await p.click('.op-launch'); await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const opened = await p.waitForFunction(() => window.__bt.zwiftWrites.some(w => w[0] === 0x04 && w[1] === 0x22), null, { timeout: 20000 }).then(() => true, () => false);
  const session = await p.evaluate(() => window.__bt.zwiftWrites.map(w => w.map(x => x.toString(16).padStart(2, '0')).join(' ')));
  const erg = await p.evaluate(() => window.__bt.writes.some(w => w[0] === 5));
  check('zwift hub: paired, it says it shifts by itself; in smart gears the ride opens its Zwift session and sends the road and the gear, no ERG target', /zwift gears/i.test(listed) && opened && session[0] === '52 69 64 65 4f 6e 02 01' && session[1] === '41 08 05' && session.some(w => w.startsWith('04 2a')) && session.includes('00 08 88 04') && !erg, `${listed.replace(/\s+/g, ' ').slice(0, 80)} · ${session.slice(0, 5).join(' | ')} · ERG ${erg}`);
  const before = (await p.evaluate(() => window.__bt.zwiftWrites.length));
  await p.click('body', { position: { x: 640, y: 400 } }); await p.keyboard.press('BracketRight');
  const shifted = await p.waitForFunction(n => window.__bt.zwiftWrites.slice(n).some(w => w[0] === 0x04 && w[1] === 0x2a), before, { timeout: 5000 }).then(() => true, () => false);
  const after = await p.evaluate(n => window.__bt.zwiftWrites.slice(n).map(w => w.map(x => x.toString(16).padStart(2, '0')).join(' ')), before);
  // The gear leads its message (field 2); the weights ride along when they changed since the
  // session opened (zwiftHub.ts), as they can on the first shift.
  check('zwift hub: a shift (]) is the new gear and its query, at once', shifted && after.some(w => /^04 2a [0-9a-f]{2} 10 /.test(w)) && after.includes('00 08 88 04'), after.join(' | ').slice(0, 160));
  await ctx.close();
});

await section('workout on a trainer', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(simulatedTrainer);
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await p.getByRole('button', { name: /Pair trainer control$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  await p.click('.op-modes [data-mode=workout]');
  await p.click('.op-mode [role=radiogroup][aria-label=Workout] button:has-text("Recovery")');
  await p.click('.op-launch'); await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const target = await p.waitForFunction(() => window.__bt.writes.some(w => w[0] === 5 && (w[1] | (w[2] << 8)) === 100), null, { timeout: 20000 }).then(() => true, () => false);
  const panel = await p.waitForSelector('.hud-workout', { timeout: 5000 }).then(el => el.innerText(), () => '');
  const ergOn = await p.$eval('.hud-workout button[aria-pressed=true]', el => el.textContent).catch(() => '');
  // The trainer still holds it a moment later (nothing else took over the load), and the panel says ERG holds it.
  await p.waitForTimeout(1500);
  const sent = await p.evaluate(() => window.__bt.writes.filter(w => w[0] === 5).map(w => w[1] | (w[2] << 8)).slice(-3));
  check('workout on a trainer: chosen at home, its 100 W target goes to the trainer in ERG', target && sent.at(-1) === 100 && /Recovery 30/i.test(panel) && /Hold\s*100/i.test(panel) && ergOn === 'ERG', `${JSON.stringify(sent)} · ${ergOn} · ${panel.replace(/\s+/g, ' ').slice(0, 90)}`);
  // The power zone beside POWER (as MyWhoosh shows it): the 3 s watts against the rider's FTP.
  const zoneChip = await p.waitForSelector('.hud-ride-stats .ride-zone', { timeout: 5000 }).then(el => el.textContent(), () => null);
  check('workout on a trainer: the power zone shows beside POWER, in its colour', /^Z[1-7]$/.test(zoneChip ?? ''), zoneChip ?? 'none');
  // No small print by the numbers (the owner's): POWER says its watts, no W/kg beside it, no zone
  // strip under it; time and distance as big as the rest.
  const plain = await p.evaluate(() => { const row = [...document.querySelectorAll('.hud-ride-stats .ride-stat')].find(r => /POWER/.test(r.querySelector('.label')?.textContent ?? '')); return { unit: row?.querySelector('.unit')?.textContent, strip: !!document.querySelector('.hud-ride-stats .ride-zones'), time: document.querySelector('.hud-ride-stats [data-field=time] .value')?.textContent, km: document.querySelector('.hud-ride-stats [data-field=distance] .unit')?.textContent }; });
  check('workout on a trainer: POWER in watts alone, no zone strip, time and distance as rows of their own', plain.unit === 'W' && !plain.strip && /^\d+:\d\d/.test(plain.time ?? '') && plain.km === 'km', JSON.stringify(plain));
  // A workout takes the bottom of the screen (its effort is the trainer's, not the road's): no grade
  // panel, the workout card there instead.
  const layout = await p.evaluate(() => ({ grade: !!document.querySelector('.hud-grade'), card: (r => r && innerHeight - r.bottom < 40)(document.querySelector('.hud-workout')?.getBoundingClientRect()) }));
  await p.screenshot({ path: `${out}workout-erg.png` });
  check('workout on a trainer: the workout card holds the bottom of the screen, no grade panel', !layout.grade && layout.card, JSON.stringify(layout));
  await ctx.close();
});

// 2c. Work me out: it needs a smart trainer (All out a heart-rate strap too) before it starts; with
// the trainer, a 20-minute Hard session starts in the coach's wind: the warm-up's watts on the
// trainer at the rider's cadence, the block and the wind on the HUD.
// Today's pick (todayPick.ts, research/today-*.md): the companion preselects Work me out from the
// rides this browser logged and says why in the mode's own note, ending in the chips' own words; the
// chips it moved light up once; a chip changed is the rider's for the day (the line goes, and stays
// gone after a reload); off in Rider & bike, the chips keep the last choice; nothing logged, a
// calibration ride.
await section("today's pick", async () => {
  // Yesterday at 6 pm by the calendar (30 hours back is the day before just after midnight).
  const y = new Date(); y.setDate(y.getDate() - 1); y.setHours(18, 0, 0, 0);
  const at = y.getTime();
  const hardYesterday = JSON.stringify([{ at, route: 'harbour_crit', title: 'Harbour Crit', distance: 15000, time: 2700, climb: 20, power: 190, laps: 4, session: 'coach-hard-45', np: 215, ftp: 250, measured: 1 },
    { at: at - 9 * 864e5, route: 'harbour_crit', title: 'Harbour Crit', distance: 15000, time: 2700, climb: 20, power: 170, laps: 4, session: 'coach-steady-45', np: 175, ftp: 250, measured: 1 }]);
  // The rider's last choice was Hard 45: the pick moves both chips.
  const c = await context({ simple: true, storage: { 'op:rides': hardYesterday, 'op:rideMode': JSON.stringify({ mode: 'coach', coach: 'coach-hard-45' }) } }), page = await c.newPage();
  await page.goto(`${base}/`); await page.click('.op-modes [data-mode=coach]');
  const lit = await page.$$eval('.op-mode-chips [data-moved]', els => els.map(e => e.textContent)).catch(() => []);
  const note = await page.locator('.op-mode-note[data-today]').innerText().catch(() => '');
  const checked = await page.$$eval('.op-mode-chips [role=radio][aria-checked=true]', els => els.map(e => e.textContent));
  check("today's pick: a Hard yesterday preselects Steady 30 (the 48 h rule), the line ending in the chips' words, the moved chips lit once", /^Yesterday's Hard 45: Steady 30 today, 48 h between hard days\./.test(note) && checked.includes('30 min') && checked.includes('Steady') && lit.includes('30 min') && lit.includes('Steady'), `${note} · ${checked.join(',')} · lit ${lit.join(',')}`);
  await page.getByRole('radio', { name: 'Hard' }).click();
  const changed = await page.$eval('.op-mode-note', el => ({ today: el.hasAttribute('data-today'), text: el.textContent }));
  await page.reload(); await page.click('.op-modes [data-mode=coach]');
  const after = { checked: await page.$$eval('.op-mode-chips [role=radio][aria-checked=true]', els => els.map(e => e.textContent)), today: !!(await page.$('.op-mode-note[data-today]')) };
  check("today's pick: a chip changed is the rider's for the day (the line goes, and stays gone after a reload)", !changed.today && /Three-minute efforts/.test(changed.text) && after.checked.includes('Hard') && !after.today, JSON.stringify(after));
  // Off in Rider & bike: no pick, the chips as before.
  await page.goto(`${base}/profile/rider`); await page.getByRole('group', { name: "Today's pick" }).getByRole('button', { name: 'Off' }).click();
  await page.goto(`${base}/`); await page.click('.op-modes [data-mode=coach]');
  check("today's pick: off in Rider & bike, no line", !(await page.$('.op-mode-note[data-today]')));
  await c.close();
  const fresh = await context({ simple: true }), p2 = await fresh.newPage();
  await p2.goto(`${base}/`); await p2.click('.op-modes [data-mode=coach]');
  const first = await p2.locator('.op-mode-note[data-today]').innerText().catch(() => '');
  check("today's pick: nothing logged, Steady 30 to calibrate, saying so", /^No rides logged yet: Steady 30 today, to calibrate\./.test(first), first.slice(0, 80));
  await fresh.close();
  // The rider's word: with a hard pick the line offers "Flat legs today"; said, the pick is steady
  // and the line says why; unsaid, the hard pick is back. A steady pick doesn't ask.
  const fourDays = JSON.parse(hardYesterday).map(r => ({ ...r, at: r.at - 3 * 864e5 }));
  const legs = await context({ simple: true, storage: { 'op:rides': JSON.stringify(fourDays) } }), p3 = await legs.newPage();
  await p3.goto(`${base}/`); await p3.click('.op-modes [data-mode=coach]');
  const line = () => p3.locator('.op-mode-note[data-today]').innerText().catch(() => '');
  const chips = () => p3.$$eval('.op-mode-chips [role=radio][aria-checked=true]', els => els.map(e => e.textContent).join(','));
  const hard = { note: await line(), chips: await chips() };
  await p3.click('.op-mode-flat');
  const flat = { note: await line(), chips: await chips(), on: await p3.getAttribute('.op-mode-flat', 'aria-pressed') };
  await p3.locator('.op-mode').screenshot({ path: `${out}flat-legs.png` });
  await p3.click('.op-mode-flat');
  const back = { note: await line(), chips: await chips() };
  check("today's pick: flat legs today turns the hard pick steady, saying so, and back again", /Hard 45 today\. Flat legs today\? Steered by/.test(hard.note) && /^Flat legs today: Steady 30 today, no hard session\. Undo\. Steered by/.test(flat.note) && flat.chips === '30 min,Steady' && flat.on === 'true' && back.chips === hard.chips && back.note === hard.note, JSON.stringify({ hard, flat, back }));
  await legs.close();
});

// The companion's line after a measured ride: tomorrow's session (the pick tomorrow's home shows).
await section("tomorrow's pick", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(simulatedTrainer);
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  // The pick before the ride (nothing logged here yet), to see it made again after it.
  await p.click('.op-modes [data-mode=coach]');
  const pickBefore = await p.locator('.op-mode-note[data-today]').innerText().catch(() => '');
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  // Three earlier rides saved here, each 2 min at 100 W: a minute ridden at the trainer's ~150 W is a new best.
  await p.evaluate(async () => {
    const rides = [1, 2, 3].map(k => { const start = Date.now() - k * 864e5, samples = Array.from({ length: 120 }, (_, i) => ({ t: start + i * 1000, d: i * 8, alt: 0, v: 8, p: 100 }));
      return { id: `e2e-earlier-${k}`, map: 'harbour_crit', title: 'Earlier', samples, efforts: [], events: [{ t: start, kind: 'start' }], savedAt: start + 120_000, finished: false, ended: true, s: 0, routeLength: 3200, closed: true, stats: { distance: 960, time: 120, climb: 0, energy: 12, maxSpeed: 8, laps: 0, bestLapMs: 0 } }; });
    await new Promise((resolve, reject) => { const r = indexedDB.open('openpack', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('rides')) r.result.createObjectStore('rides', { keyPath: 'id' }); }; r.onsuccess = () => { const tx = r.result.transaction('rides', 'readwrite'); for (const ride of rides) tx.objectStore('rides').put(ride); tx.oncomplete = () => { r.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); }; r.onerror = () => reject(r.error); });
  });
  await ride(p, '', true);
  await p.waitForFunction(() => Number(document.querySelector('.hud-ride-stats [data-field=distance] .value')?.textContent ?? 0) >= .65, null, { timeout: 120000 }).catch(() => {});
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  await p.click('.ride-menu .menu-end');
  const line = await p.waitForSelector('[data-next-pick]', { timeout: 8000 }).then(el => el.innerText(), () => '');
  check("tomorrow's pick: after a measured ride, one summary line says tomorrow's session", /^One ride logged so far: Steady 30 tomorrow, then Hard\.$/i.test(line), line);
  const best = await p.waitForSelector('[data-bests]', { timeout: 8000 }).then(el => el.innerText(), () => '');
  await p.locator('.route-complete').screenshot({ path: `${out}summary-best.png` }).catch(() => {});
  check('power bests: a minute over every earlier ride saved here is said once, with how much', /^New best 1 min: 1\d\d W, [4-7]\d W over your old$/i.test(best), best);
  // Home again by the summary's own link (no page load): the pick is made again from the new ride.
  await p.click('.route-complete a:has-text("Choose a route")'); await p.waitForSelector('.op-modes');
  await p.click('.op-modes [data-mode=coach]');
  const pickAfter = await p.locator('.op-mode-note[data-today]').innerText().catch(() => '');
  check("today's pick: back home after a ride, the pick is made again from it", /^No rides logged yet/.test(pickBefore) && /^One ride logged so far: Steady 30 today, then Hard\./.test(pickAfter), `${pickBefore.slice(0, 40)} → ${pickAfter.slice(0, 60)}`);
  await ctx.close();
});

await section('work me out', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(simulatedTrainer);
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.click('.op-modes [data-mode=coach]');
  const blocked = await p.$eval('.op-launch', b => ({ disabled: b.disabled, text: b.innerText.trim() }));
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await p.getByRole('button', { name: /Pair trainer control$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('radio', { name: 'All out' }).click();
  const heart = await p.$eval('.op-launch', b => b.innerText.trim());
  await p.getByRole('radio', { name: 'Hard' }).click(); await p.getByRole('radio', { name: '20 min' }).click();
  const ready = await p.$eval('.op-launch', b => ({ disabled: b.disabled, text: b.innerText.trim() }));
  check('work me out: needs a smart trainer, and for All out a heart-rate strap, before it starts', blocked.disabled && /NEEDS A SMART TRAINER/.test(blocked.text) && /NEEDS A HEART-RATE STRAP/.test(heart) && !ready.disabled && /WORK ME OUT/.test(ready.text), `${blocked.text} · ${heart} · ${ready.text}`);
  await p.click('.op-launch'); await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  // The start said in the middle of the screen, big: what to hold, and how the coach's wind works.
  const cue = await p.waitForSelector('.hud-workout-cue', { timeout: 20000 }).then(el => el.innerText(), () => '');
  const panel = await p.waitForFunction(() => { const el = document.querySelector('.hud-workout'); return el && /Hold/i.test(el.textContent) && /Warm up/i.test(el.textContent) ? el.innerText : null; }, null, { timeout: 20000 }).then(h => h.jsonValue(), () => '');
  // Warm-up at 50 % of 200 W, rising: the trainer's load at the rider's 90 rpm about that.
  const load = await p.waitForFunction(() => { const w = window.__bt.writes.filter(w => w[0] === 5).map(w => w[1] | (w[2] << 8)).at(-1); return w >= 80 && w <= 140 ? w : null; }, null, { timeout: 15000 }).then(h => h.jsonValue(), () => null);
  const wind = /^Go · \d+ W/i.test(cue) && /coach's wind sets it/i.test(cue) ? cue.replace(/\s+/g, ' ') : null;
  await p.screenshot({ path: `${out}work-me-out.png` });
  check('work me out: the coach\'s wind in smart gears, the warm-up\'s watts at the rider\'s cadence; the start said big mid-screen, block on the HUD', !!panel && load !== null && !!wind, `${String(panel).replace(/\s+/g, ' ').slice(0, 80)} · ${load} W · ${wind}`);
  await ctx.close();
});

// 2c'. Hold the wheel (wheelGame.ts): Work me out as a game. The session's pace partner rides its
// watts; the rider (a trainer at about 150 W) holds its wheel in the warm-up, and in an effort over
// 200 W falls back: told to close the gap, then dropped.
await section('hold the wheel', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  await ctx.addInitScript(simulatedTrainer);
  // No pack: its draft would carry the rider (the wheel to hold is the pace partner's).
  await ctx.addInitScript(() => localStorage.setItem('op:pack', 'off'));
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.click('.op-modes [data-mode=coach]');
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await p.getByRole('button', { name: /Pair trainer control$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('radio', { name: 'Hard' }).click(); await p.getByRole('radio', { name: '20 min' }).click();
  await p.getByRole('switch', { name: 'Hold the wheel' }).click();
  const note = await p.$eval('.op-mode-note', el => el.textContent);
  await p.click('.op-launch'); await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const start = await p.waitForSelector('.hud-workout-cue', { timeout: 20000 }).then(el => el.innerText(), () => '');
  check('hold the wheel: chosen in Work me out, said at the start', /stay on its wheel/i.test(note) && /dropped, you lose/i.test(start), start.replace(/\s+/g, ' '));
  // On to the first effort (over 200 W): the rider at 150 W falls back off the wheel.
  const hold = () => p.$eval('.workout-now strong', el => parseInt(el.textContent, 10) || 0);
  for (let i = 0; i < 8 && await hold() < 200; i++) { await p.hover('.hud-workout'); await p.click('.hud-workout [aria-label="On one step"]'); await p.waitForTimeout(300); }
  const gapped = await p.waitForFunction(() => /^Close the gap/i.test(document.querySelector('.hud-workout-cue')?.textContent ?? '') ? document.querySelector('.hud-workout-cue').innerText : null, null, { timeout: 60000 }).then(h => h.jsonValue(), () => null);
  const dropped = await p.waitForFunction(() => /^Dropped/i.test(document.querySelector('.hud-workout-cue')?.textContent ?? '') ? document.querySelector('.hud-workout-cue').innerText : null, null, { timeout: 150000 }).then(h => h.jsonValue(), () => null);
  await p.screenshot({ path: `${out}hold-the-wheel.png` });
  check('hold the wheel: falling back in an effort, told to close the gap with the seconds left, then dropped', !!gapped && /dropped in \d+ s/i.test(gapped) && !!dropped && /held \d+:\d\d/i.test(dropped), `${String(gapped).replace(/\s+/g, ' ')} · ${String(dropped).replace(/\s+/g, ' ')}`);
  await ctx.close();
});

// 2d. Work me out by the heart: All out wants a heart rate (here the trainer's own); in an effort, a
// heart over its band for 15 s makes the coach ease the session 5 % and say why.
await section('work me out by the heart', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
  // A maximum heart rate the rider measured (Rider & bike): the bands are set from it, not the age.
  await ctx.addInitScript(() => { window.__simHr = 130; localStorage.setItem('op:hrMax', '200'); });
  await ctx.addInitScript(simulatedTrainer);
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await p.getByRole('button', { name: /Pair trainer control$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  await p.click('.op-modes [data-mode=coach]');
  await p.getByRole('radio', { name: 'All out' }).click(); await p.getByRole('radio', { name: '20 min' }).click();
  const ready = await p.$eval('.op-launch', b => !b.disabled && /WORK ME OUT/.test(b.innerText));
  await p.click('.op-launch'); await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await p.waitForFunction(() => /Warm up/i.test(document.querySelector('.hud-workout')?.textContent ?? ''), null, { timeout: 20000 });
  // On to the first effort, then the heart runs high.
  for (let i = 0; i < 6 && !/1 min effort/i.test(await p.textContent('.hud-workout')); i++) { await p.click('.hud-workout [aria-label="On one step"]'); await p.waitForTimeout(250); }
  await p.evaluate(() => { window.__simHr = 192; });
  // The band is said in the big cue once the heart is over it (8 s; the coach eases it at 15 s).
  const band = await p.waitForFunction(() => /aim (\d+)–(\d+)/.exec(document.querySelector('.hud-workout-cue')?.textContent ?? '')?.slice(0, 3) ?? null, null, { timeout: 30000 }).then(h => h.jsonValue(), () => null);
  const eased = await p.waitForFunction(() => { const t = document.querySelector('.hud-workout')?.textContent ?? ''; return /Heart rate high/.test(t) && /95%/.test(t) ? t : null; }, null, { timeout: 30000 }).then(h => h.jsonValue(), () => null);
  check('work me out: the heart bands come from the maximum the rider set (200 bpm: 86–95 %, 172–190)', !!band && band[1] === '172' && band[2] === '190', band?.[0] ?? 'no band');
  // The HR row says its zone, as the POWER row does: 192 of a 200 bpm max is zone 5.
  const hrChip = await p.waitForFunction(() => document.querySelector('.hud-ride-stats [data-field=hr] .ride-zone')?.textContent === 'Z5', null, { timeout: 8000 }).then(() => 'Z5', () => p.evaluate(() => document.querySelector('.hud-ride-stats [data-field=hr] .ride-zone')?.textContent ?? 'none'));
  check('heart-rate zone: the HR row says its zone at the max the rider set (192 of 200: Z5)', hrChip === 'Z5', hrChip);
  await p.screenshot({ path: `${out}work-me-out-heart.png` });
  check('work me out: All out rides by the heart; over its band in an effort, the coach eases it 5 % and says so', ready && !!eased, String(eased ?? await p.textContent('.hud-workout')).replace(/\s+/g, ' ').slice(0, 140));
  await ctx.close();
});

// 3. The 3D frame rate while riding.
await section('3D frame rate', async () => {
  const c = await context({ storage: { 'op:weight': '75' } }), page = await c.newPage();
  await ride(page);
  await page.evaluate(() => window.__openpackProfile.setPower(250)); await page.waitForTimeout(1500);
  const riding = await renders(page);
  check('3D: draws while riding', riding > 20, `${riding} fps`);
  await page.screenshot({ path: `${out}ride.png` });
  await c.close();
});

// 5. A typed workout rides; +1 minute lengthens its step; a reload picks it up at its step.
await section('typed workout', async () => {
  const c = await context({ simple: true }), page = await c.newPage();
  await ride(page, '', true);
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.getByRole('tab', { name: 'Workout' }).click();
  await page.selectOption('select[aria-label="Workout"]', 'text');
  await page.fill('textarea[aria-label="Type a workout"]', 'Warmup\n- 1m ramp 50-75%\n\nMain set 2x\n- 2m 90%\n- 1m 55%');
  await page.click('.typed-workout button:has-text("Ride it")');
  await page.keyboard.press('Escape');
  const panel = () => page.textContent('.hud-workout').then(t => t.replace(/\s+/g, ' '));
  check('workout: typed and riding', /Your workout · 7 min/.test(await panel()));
  await page.click('button[aria-label="One more minute of this step"]');
  // The 1-minute ramp and one more: 2:00 left of it (give or take the seconds ridden).
  check('workout: +1 minute', /Left(2:00|1:5\d)Next180 W/.test(await panel()), (await panel()).slice(0, 60));
  // A few seconds ridden (a ride is saved once it has some).
  await page.click('body', { position: { x: 640, y: 400 } }); await page.keyboard.down('w'); await page.waitForTimeout(3000); await page.keyboard.up('w');
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.click('button:has-text("Save ride")'); await page.waitForTimeout(800); await page.keyboard.press('Escape');
  await page.reload(); await page.waitForSelector('.simple-map canvas', { timeout: 30000 }); await page.waitForTimeout(1200);
  const after = await panel().catch(() => '');
  check('workout: picked up at its step after a reload', /Left1:[45]\dNext180 W/.test(after), after.slice(0, 60));
  await c.close();
});

// A workout in plain words: read into step lines to check (not ridden as read), then ridden.
await section('plain words workout', async () => {
  const c = await context({ simple: true }), page = await c.newPage();
  await ride(page, '', true);
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.getByRole('tab', { name: 'Workout' }).click();
  await page.selectOption('select[aria-label="Workout"]', 'text');
  await page.fill('textarea[aria-label="Type a workout"]', '1 min warm up, 2x2 at tempo, 1 easy between');
  await page.click('.typed-workout button:has-text("Ride it")');
  const read = await page.waitForSelector('.typed-workout .ride-save-note', { timeout: 5000 }).then(el => el.innerText(), () => '');
  const lines = await page.inputValue('textarea[aria-label="Type a workout"]');
  check('plain words: read into steps to check, not ridden yet', /^Read as 7 min/.test(read) && lines === 'Warmup\n- 1m ramp 50-75%\n\nMain set 2x\n- 2m 83%\n- 1m 50%' && !(await page.$('.hud-workout')), `${read} · ${JSON.stringify(lines)}`);
  await page.click('.typed-workout button:has-text("Ride it")');
  await page.keyboard.press('Escape');
  check('plain words: then ridden', /Your workout · 7 min/.test(await page.textContent('.hud-workout').catch(() => '')));
  await c.close();
});

// 6. A key taught to "Shift harder" shifts; a riding key can't be taken.
await section('controls', async () => {
  const c = await context(), page = await c.newPage();
  await ride(page);
  await page.click('canvas');
  await page.keyboard.press('Escape'); await page.waitForSelector('.ride-menu');
  await page.getByRole('tab', { name: 'Setup' }).click();
  await page.click('.ride-menu-grid button:has-text("Controllers")');
  await page.click('.device-mapping > summary');
  await page.locator('.binding-row', { hasText: 'Shift harder' }).locator('button.setup-text-button').click();
  await page.keyboard.press('PageUp'); await page.waitForTimeout(150);
  check('controls: Page Up taught to Shift harder', /Key Page Up/.test(await page.locator('.binding-row', { hasText: 'Shift harder' }).innerText()));
  await page.locator('.binding-row', { hasText: 'Brake' }).locator('button.setup-text-button').click();
  await page.keyboard.press('KeyW'); await page.waitForTimeout(150);
  check('controls: a riding key cannot be taken', /already rides/.test(await page.textContent('.controller-bindings .setup-note')));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200); await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  if (await page.$('.ride-menu')) await page.keyboard.press('Escape');
  await page.click('canvas').catch(() => {});
  const gear0 = (await page.evaluate(() => window.__openpackProfile.controllerState())).gear;
  await page.keyboard.press('PageUp'); await page.waitForTimeout(150);
  check('controls: Page Up shifts', (await page.evaluate(() => window.__openpackProfile.controllerState())).gear === gear0 + 1);
  await c.close();
});

// 7. The phone link: the ride hosts a code, a phone joins it, sees numbers, and pauses the ride
// (relayed through the game server to the Go API).
await section('phone link', async () => {
  const c = await context({ simple: true }), page = await c.newPage();
  await page.goto(`${base}/`);
  const link = await page.evaluate(() => new Promise(res => {
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/remote`, host = new WebSocket(url), got = [];
    host.onopen = () => host.send(JSON.stringify({ t: 'host' }));
    host.onmessage = e => { const m = JSON.parse(e.data); got.push(m.t);
      if (m.t === 'code') { const phone = new WebSocket(url); phone.onopen = () => phone.send(JSON.stringify({ t: 'join', code: m.code }));
        phone.onmessage = p => { const q = JSON.parse(p.data); got.push('phone:' + q.t); if (q.t === 'joined') host.send(JSON.stringify({ t: 'state', power: 250 })); if (q.t === 'state') phone.send(JSON.stringify({ t: 'cmd', action: 'pause' })); }; }
      if (m.t === 'cmd') { host.close(); res(got); } };
    setTimeout(() => res(got), 5000);
  }));
  check('phone link: code, join, numbers to the phone, a button back to the ride', ['code', 'phone:joined', 'phone:state', 'cmd'].every(t => link.includes(t)), link.join(','));
  await c.close();
});

// The open road is multiplayer: two riders on a route's public room see each other, and one who
// leaves goes from the list.
await section('public road', async () => {
  const rider = async name => { const c = await context({ simple: true, storage: { 'op:name': name, 'op:pack': 'off' } }), p = await c.newPage(); await ride(p, '', true); return p; };
  const a = await rider('Ana e2e'), b = await rider('Ben e2e');
  check('public road: two riders on a route see each other', await sees(a, 'Ben e2e') && await sees(b, 'Ana e2e'), JSON.stringify([await nearby(a), await nearby(b)]));
  await b.context().close();
  check('public road: a rider who leaves goes from the list', await sees(a, 'Ben e2e', false), JSON.stringify(await nearby(a)));
  await a.context().close();
});

// A rider's own route is private: two riders on it without an invite each ride alone; with the
// invite's code they ride together.
await section('custom route privacy', async () => {
  const res = await fetch(`${base}/api/routes/custom`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ name: 'e2e private loop', world: 'alpine', distanceKm: 3, hilliness: .2, twistiness: .3, seed: 7 }) });
  const map = (await res.json()).map?.meta?.routeId; // the route as saved: its id is route_<hash>
  const rider = async (name, query = '') => { const c = await context({ simple: true, storage: { 'op:name': name, 'op:pack': 'off' } }), p = await c.newPage(); await p.goto(`${base}/play?map=${map}${query}`); await p.waitForSelector('.simple-map canvas', { timeout: 30000 }); return p; };
  const a = await rider('Cai e2e'), b = await rider('Dee e2e');
  await a.waitForTimeout(3000);
  check('own route: without an invite, riders on it ride alone', /^route_/.test(map) && !(await sees(a, 'Dee e2e')) && !(await sees(b, 'Cai e2e')), JSON.stringify([map, await nearby(a), await nearby(b)]));
  await a.context().close(); await b.context().close();
  // With the invite's code, riders with an account ride together; a guest with it is told it's for accounts.
  const member = async (name, query) => { const m = await racer(name, { 'op:pack': 'off' }, { meter: false }); await m.page.goto(`${base}/play?map=${map}${query}`); await m.page.waitForSelector('.simple-map canvas', { timeout: 30000 }); return m; };
  const invite = `&room=${roomCode()}`, c1 = await member('Cai e2e', invite), c2 = await member('Dee e2e', invite);
  check('own route: with the invite, together', await sees(c1.page, 'Dee e2e') && await sees(c2.page, 'Cai e2e'));
  const g = await rider('Guest e2e', invite), told = await g.waitForSelector('.hud-needs-account', { timeout: 15000 }).then(el => el.innerText(), () => '');
  check('own route: a guest with the invite while others ride it is told riding together is for accounts', /group rides are for riders with an account/i.test(told) && !(await sees(c1.page, 'Guest e2e')), told.replace(/\s+/g, ' '));
  await g.context().close(); await c1.gone(); await c2.gone(); await c1.ctx.close(); await c2.ctx.close();
});

// Accounts (the Go API in development: it shows the emailed code): the first device fills a new
// account, a second device takes its settings, and the test account is deleted.
await section('account', async () => {
  const email = `e2e-${Date.now()}@example.com`;
  const signIn = async page => {
    await page.goto(`${base}/`); await page.click('.op-account-chip'); await page.waitForURL(/\/profile\/account$/);
    const dialog = page.locator('.profile-panel');
    await dialog.getByLabel('Email').fill(email); await dialog.getByRole('button', { name: 'Email me a code' }).click();
    const code = (await dialog.locator('.ride-save-note b').innerText()).trim();
    await dialog.locator('.account-code-input').fill(code); await dialog.getByRole('button', { name: 'Sign in' }).click();
    return page.waitForSelector('.op-account-chip[data-signed-in=true]', { timeout: 8000 }).then(() => true, () => false);
  };
  const a = await (await context({ storage: { 'op:weight': '64', 'op:ftp': '250', 'op:name': 'Ana', 'op:hrMax': '190' } })).newPage();
  const inA = await signIn(a);
  await a.waitForTimeout(5000); // settings go to the account every 4 s
  const b = await (await context({ storage: { 'op:weight': '80', 'op:ftp': '180', 'op:hrMax': '175' } })).newPage();
  const inB = await signIn(b); await b.waitForTimeout(1500);
  const synced = await b.evaluate(() => ({ weight: localStorage.getItem('op:weight'), ftp: localStorage.getItem('op:ftp'), hrMax: localStorage.getItem('op:hrMax') }));
  check('account: signed in by emailed code; a second device takes the account\'s settings', inA && inB && synced.weight === '64' && synced.ftp === '250' && synced.hrMax === '190', JSON.stringify(synced));
  // Max HR cleared on one device is cleared on the other, not brought back from it.
  await a.goto(`${base}/profile/rider`); const hrField = a.getByLabel('Max heart rate');
  await hrField.fill(''); await hrField.blur(); await a.waitForTimeout(5000);
  await b.goto(`${base}/profile/rider`); await b.waitForSelector('.op-account-chip[data-signed-in=true]', { timeout: 8000 }).catch(() => {}); await b.waitForTimeout(1500);
  const cleared = { b: await b.getByLabel('Max heart rate').inputValue().catch(() => '?'), account: await b.evaluate(() => fetch('/api/v1/me/preferences').then(r => r.json()).then(d => d.preferences['op:hrMax'])) };
  check('account: Max HR cleared on one device is cleared on the other', cleared.b === '' && cleared.account === 'none', JSON.stringify(cleared));
  const gone = await a.evaluate(email => fetch('/api/v1/me', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmEmail: email }) }).then(r => r.status), email);
  check('account: the test account deleted', gone === 204, String(gone));
  await a.context().close(); await b.context().close();
});

// Sign in with Google, where the server has a Google client: the account offers it, and its link
// leaves for Google with this site's return address, PKCE and a one-sign-in state cookie. (The
// round trip needs a Google account; the backend's google_test.go plays Google for it.)
await section('google sign-in', async () => {
  const session = await (await fetch(`${base}/api/v1/session`)).json();
  if (!session.signIn?.google) { check('google: not set up on this server (no client), not offered', !session.signIn?.google); return; }
  const page = await (await context()).newPage();
  await page.goto(`${base}/profile/account`);
  const offered = await page.waitForSelector('.account-google', { timeout: 15000 }).then(() => true, () => false);
  const res = await fetch(`${base}/api/v1/auth/google/start`, { redirect: 'manual' });
  const to = new URL(res.headers.get('location') ?? 'about:blank'), q = to.searchParams;
  check('google: the account offers it; it leaves for Google with this site\'s return address, PKCE and a state cookie',
    offered && res.status === 302 && q.get('redirect_uri') === `${base}/google/redirect` && q.get('code_challenge_method') === 'S256' && !!q.get('state') && /op_google=/.test(res.headers.get('set-cookie') ?? ''),
    `${res.status} ${to.origin}${to.pathname} redirect_uri=${q.get('redirect_uri')}`);
  const back = await fetch(`${base}/google/redirect?code=x&state=${encodeURIComponent(q.get('state') ?? '')}`, { redirect: 'manual' });
  check('google: a return without its sign-in\'s cookie signs no one in', /\/profile\/account\?signin_error=/.test(back.headers.get('location') ?? '') && !/op_session=[^;]/.test(back.headers.get('set-cookie') ?? ''), back.headers.get('location') ?? '');
  await page.context().close();
});

// Ride ons: two riders in a private room; Ana presses R and the room tells Ben who it is from and
// Ana that it went; alone, R says there is no one near.
await section('ride ons', async () => {
  const code = roomCode(), accounts = [];
  // Riding together in a private room is for accounts: each signs in first.
  const join = async (name, room = `&room=${code}`) => { const m = await racer(name, { 'op:pack': 'off' }, { meter: false }); accounts.push(m); const p = m.page; await p.goto(`${base}/play?map=${MAP}${room}`); await p.waitForSelector('.simple-map canvas', { timeout: 30000 }); return p; };
  const banner = (page, re) => page.waitForFunction(re => new RegExp(re).test(document.querySelector('.hud-segment-banner')?.textContent ?? ''), re.source, { timeout: 8000 }).then(() => page.textContent('.hud-segment-banner'), () => null);
  const ana = await join('Ana e2e'), ben = await join('Ben e2e');
  const met = await sees(ana, 'Ben e2e');
  await ana.click('body', { position: { x: 640, y: 400 } }); await ana.keyboard.press('KeyR');
  const got = await banner(ben, /Ana e2e.*gave you a ride on/), sent = await banner(ana, /sent.*Ben e2e/);
  await ben.screenshot({ path: `${out}ride-on.png` });
  check('ride ons: R gives one to the rider near you; the room tells them who from, and you that it went', met && !!got && !!sent, `${got} · ${sent}`);
  // A tap on a person in the riders list gives them one (no key, no controller: touch, a mouse).
  await ben.click('.hud-nearby button.is-person');
  const tapped = await banner(ana, /Ben e2e.*gave you a ride on/);
  // The summary says them: Ana got one and gave one.
  await ana.keyboard.press('Escape'); await ana.waitForSelector('.ride-menu'); await ana.click('.menu-end');
  const line = await ana.waitForSelector('[data-rideons]', { timeout: 8000 }).then(e => e.innerText(), () => '');
  check('ride ons: a tap on a person in the riders list gives one; the summary says who from and how many given', !!tapped && /^1 ride on from Ben e2e · 1 given$/i.test(line.trim()), `${tapped} · ${line}`);
  for (const m of accounts) await m.gone();
  await ana.context().close(); await ben.context().close();
  const alone = await join('Cy e2e', `&room=${roomCode()}`);
  await alone.click('body', { position: { x: 640, y: 400 } }); await alone.keyboard.press('KeyR');
  check('ride ons: alone, R says there is no one near', !!(await banner(alone, /No one near/)));
  await accounts.at(-1).gone();
  await alone.context().close();
});

// Segment boards: a signed-in rider on a power meter rides the desert oval's back-stretch sprint; the
// room times it (its clock, its honest-numbers check), it goes on the board, and the banner says
// the place. The test account is deleted after (its times with it).
await section('segment boards', async () => {
  // In 3D (the sprint is reached by the development jump), on the power meter.
  const { ctx: c, page, email } = await racer('Seg e2e', { 'op:pack': 'off', 'op:renderQuality': 'sharp', 'op:weekGoal': '10' });
  await ride(page);
  await page.waitForFunction(() => Number(document.querySelector('.ride-stat-main')?.parentElement?.innerText.match(/POWER\s+(\d+)/)?.[1] ?? 0) > 100, null, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => window.__openpackProfile.teleport(560)); await page.waitForTimeout(1500);
  const line = await page.waitForFunction(() => { const m = document.querySelector('.hud-segment-banner-meta')?.textContent ?? ''; return / of \d+ today/.test(m) ? m : null; }, null, { timeout: 90000 }).then(h => h.jsonValue(), () => null);
  const medal = await page.$eval('.hud-segment-banner-kind', el => el.textContent).catch(() => '');
  await page.screenshot({ path: `${out}segment-board.png` });
  const board = await page.evaluate(() => fetch('/api/v1/segments/board?map=desert_oval&segment=back_sprint&cat=trainer&period=day').then(r => r.json()));
  // The day's fastest on the sprint (the only one today): its jersey, said after the segment's line.
  const jersey = await page.waitForFunction(() => { const b = document.querySelector('.hud-segment-banner')?.textContent ?? ''; return /sprint jersey/i.test(b) ? b : null; }, null, { timeout: 25000 }).then(h => h.jsonValue(), () => null);
  check('segment jerseys: the day\'s fastest on the sprint wears its jersey, said once the segment\'s line is done', /sprint jersey/i.test(jersey ?? '') && /Yours/.test(jersey ?? '') && /fastest sprint here/.test(jersey ?? ''), String(jersey));
  check('segment boards: the room times the sprint on measured power, it goes on the board, and the banner says the place', /^Back-Stretch Sprint · \d+(st|nd|rd|th) of \d+ today/.test(line ?? '') && !/keyboard/.test(line ?? '') && board.you?.name === 'Seg e2e' && board.you.ms > 20000 && board.you.ms < 150000, `${line} · ${JSON.stringify(board.you)}`);
  // The ride menu's Boards: the sprint's board with your row marked.
  await page.keyboard.press('Escape'); await page.getByRole('tab', { name: 'Boards' }).click();
  const mine = await page.waitForFunction(() => document.querySelector('.menu-board li[data-you]')?.textContent ?? null, null, { timeout: 8000 }).then(h => h.jsonValue(), () => null);
  await page.screenshot({ path: `${out}segment-boards-menu.png` });
  check('segment boards: the ride menu\'s Boards list the sprint with your time marked', /^1st/.test(mine ?? '') && /Seg e2e/.test(mine ?? ''), String(mine));
  // Segment Lab: your efforts under the board (the meter's watts; the pack off, no draft), and the
  // solo board has the time too.
  const history = await page.waitForSelector('.menu-board[aria-label="Back-Stretch Sprint board"] .menu-board-mine', { timeout: 8000 }).then(el => el.innerText(), () => '');
  await page.selectOption('select[aria-label="Board"]', 'day-solo');
  const solo = await page.waitForFunction(() => document.querySelector('.menu-board li[data-you]')?.textContent ?? null, null, { timeout: 8000 }).then(h => h.jsonValue(), () => null);
  check('segment boards: your efforts under the board, and the solo board (no draft) has your time', /^You: \d:\d\d\.\d at \d+ W, 0% drafting$/.test(history) && /Seg e2e/.test(solo ?? ''), `${history} · ${solo}`);
  // As Strava does: the first effort is a personal record, said as the line is crossed, and the
  // ride's summary lists the segment with its time and that medal.
  check('segment boards: the first effort on a segment is a personal record, said as it ends', /personal record/i.test(medal), medal);
  await page.getByRole('button', { name: /End ride/i }).click();
  const listed = await page.waitForSelector('.route-complete [data-segment-rank]', { timeout: 5000 }).then(el => el.innerText(), () => '');
  check('segment boards: the ride summary lists the segment, its time and medal', /^Back-Stretch Sprint · \d:\d\d\.\d · personal record$/.test(listed.trim()), listed);
  // The summary saves it to the account itself (no press of Save): the XP the ride earned, and how
  // far to the next level.
  const xp = await page.waitForSelector('.route-complete [data-xp]', { timeout: 10000 }).then(el => el.innerText(), () => '');
  const autoSaved = await page.$eval('.route-complete-save button[data-saved]', b => b.dataset.saved).catch(() => '');
  check('segment boards: ended, the summary saves the ride itself and says the XP it earned and how far to the next level', /^\+\d+ XP · \d+ to level 2$/.test(xp.trim()) && autoSaved === 'true', `${xp} · saved ${autoSaved}`);
  // And the week against the rider's goal, this ride (pedalled on the trainer) in it, as the account counted it.
  const weekLine = await page.waitForSelector('.route-complete [data-week]', { timeout: 10000 }).then(el => el.innerText(), () => '');
  check('weekly goal: saved, the summary says the week against the goal, this ride in it', /^This week · \d+ min of 10 h · 9 h \d\d to go$/.test(weekLine.trim()), weekLine);
  // Another device, the same account: entering the sprint, its banner already knows your best there.
  const other = await (await context({ storage: { 'op:pack': 'off' } })).newPage();
  await other.goto(`${base}/`); await other.click('.op-account-chip'); await other.waitForURL(/\/profile\/account$/);
  const panel = other.locator('.profile-panel');
  await panel.getByLabel('Email').fill(email); await panel.getByRole('button', { name: 'Email me a code' }).click();
  await panel.locator('.account-code-input').fill((await panel.locator('.ride-save-note b').innerText()).trim()); await panel.getByRole('button', { name: 'Sign in' }).click();
  await other.waitForSelector('.op-account-chip[data-signed-in=true]', { timeout: 8000 });
  await ride(other);
  await other.evaluate(() => window.__openpackProfile.teleport(560)); await other.waitForTimeout(1500);
  await other.click('body', { position: { x: 640, y: 400 } }); await other.keyboard.down('w');
  const known = await other.waitForFunction(() => { const m = document.querySelector('.hud-segment-banner-meta')?.textContent ?? ''; return /your best \d:\d\d\.\d/.test(m) ? m : null; }, null, { timeout: 60000 }).then(h => h.jsonValue(), () => null);
  await other.keyboard.up('w');
  check('segment boards: on another device the sprint\'s banner shows your best from the account (not yourself as the day\'s fastest)', !!known && !/Seg e2e/.test(known), String(known));
  await other.context().close();
  const gone = await page.evaluate(email => fetch('/api/v1/me', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmEmail: email }) }).then(r => r.status), email);
  const after = await page.evaluate(() => fetch('/api/v1/segments/board?map=desert_oval&segment=back_sprint&cat=trainer&period=day').then(r => r.json()));
  check('segment boards: the test account deleted, its times with it', gone === 204 && !after.rows.some(r => r.name === 'Seg e2e'), `${gone} · ${after.riders} riders`);
  await c.close();
});

// A race's pace plan: a racer on a power meter in the countdown on a hilly road sees one (from their
// FTP, with no rides of theirs to model: set, as the default 200 W is nobody's); harder up than on
// the flat, faster than an even pace.
await section('pace plan', async () => {
  const { ctx, page: p, gone } = await racer('Pacer e2e', { 'op:ftp': '250' });
  await rideOnMeter(p, `&room=${roomCode()}`, 'alpine_loop');
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  await p.click('.race-setup button:has-text("Start a race")');
  // (Shown in the countdown, 15 s: waited for as long as it lasts; a loaded machine took over 10 s.)
  const plan = await p.waitForSelector('.race-panel[data-phase=countdown] .race-plan', { timeout: 15000 }).then(el => el.innerText(), () => '');
  await p.screenshot({ path: `${out}pace-plan.png` });
  const m = /^Pace plan: (\d+) W up, (\d+) W on the flat.*about (\d+) s faster than an even (\d+) W \(from your FTP\)\.$/.exec(plan);
  check('pace plan: a racer on a hilly road gets one in the countdown, harder up than on the flat', !!m && Number(m[1]) > Number(m[2]) && Number(m[3]) >= 5, plan);
  await gone(); await ctx.close();
});

// Training plans: Plans… on the Workout tab starts one; its week's sessions come first under
// Workout, the next chosen, the tab the same height; it rides as a workout of that plan's week.
await section('plans', async () => {
  const c = await context({ simple: true, storage: { 'op:ftp': '250' } }), page = await c.newPage();
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto(`${base}/`);
  await page.click(`.op-rail-row:has-text("${LISTED}")`).catch(() => {});
  await page.click('.op-modes [data-mode=workout]');
  await page.click('.op-mode button:has-text("Plans…")');
  await page.click('.op-mode [role=radiogroup] button:has-text("FTP builder")');
  await page.click('.op-mode button:has-text("Start")');
  const tab = await page.evaluate(() => ({
    group: document.querySelector('.op-mode [role=radiogroup]')?.getAttribute('aria-label'),
    sessions: [...document.querySelector('.op-mode [role=radiogroup]')?.querySelectorAll('button') ?? []].map(o => o.textContent),
    chosen: document.querySelector('.op-mode [role=radiogroup]')?.querySelector('[aria-checked=true]')?.textContent,
    note: document.querySelector('.op-mode-note')?.textContent ?? '',
    over: (s => s.scrollHeight - s.clientHeight)(document.querySelector('.op-stage')),
    kept: JSON.parse(localStorage.getItem('op:plan') ?? 'null'),
  }));
  await page.screenshot({ path: `${out}plans.png` });
  check('plans: Plans… starts the FTP builder; its week first under Workout, the next session chosen, the tab no taller', /^FTP builder · week 1$/.test(tab.group ?? '') && tab.sessions.length === 4 && !!tab.chosen && tab.chosen === tab.sessions[0] && /FTP builder · week 1 of 6 · 0 of 4 done/.test(tab.note) && tab.over <= 0 && tab.kept?.id === 'ftp', JSON.stringify(tab));
  await page.click('.op-launch'); await page.waitForSelector('.simple-map canvas', { timeout: 30000 });
  const panel = await page.waitForSelector('.hud-workout', { timeout: 15000 }).then(el => el.innerText(), () => '');
  check('plans: it rides as that week\'s session', /Week 1 · Sweet spot 3 × 10/.test(panel), panel.replace(/\s+/g, ' ').slice(0, 120));
  await page.keyboard.press('Escape'); await page.getByRole('tab', { name: 'Workout' }).click();
  const inRide = await page.evaluate(() => [...document.querySelectorAll('.ride-menu select[aria-label=Workout] optgroup')].map(g => `${g.label}: ${g.children.length}`));
  check('plans: the ride menu\'s Workout tab offers the week\'s sessions too', inRide.includes('FTP builder · week 1: 4'), JSON.stringify(inRide));
  await c.close();
});

// Scheduled rides: a signed-in rider schedules the chosen race for later from the Race tab; its link
// shows it to someone else first on that tab; one starting soon is open, and its room has called
// its race, counting down to the start.
await section('events', async () => {
  const email = `e2e-ev-${Date.now()}@example.com`, c = await context({ simple: true, storage: { 'op:name': 'Eve e2e', 'op:pack': 'off' } }), page = await c.newPage();
  await page.goto(`${base}/`); await page.click('.op-account-chip'); await page.waitForURL(/\/profile\/account$/);
  const dialog = page.locator('.profile-panel');
  await dialog.getByLabel('Email').fill(email); await dialog.getByRole('button', { name: 'Email me a code' }).click();
  await dialog.locator('.account-code-input').fill((await dialog.locator('.ride-save-note b').innerText()).trim()); await dialog.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.op-account-chip[data-signed-in=true]', { timeout: 8000 });
  await page.goto(`${base}/`);
  await page.click(`.op-rail-row:has-text("${LISTED}")`).catch(() => {});
  await page.click('.op-modes [data-mode=race]');
  await page.click('.op-mode-later');
  const inAnHour = await page.evaluate(() => { const t = Date.now() + 3600e3, d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); });
  await page.fill('.op-event-picker input[type=datetime-local]', inAnHour);
  await page.click('.op-event-picker button:has-text("Schedule")');
  const row = await page.waitForSelector('.op-events li', { timeout: 8000 }).then(el => el.innerText(), () => '');
  await page.setViewportSize({ width: 1280, height: 760 }); await page.waitForTimeout(300);
  const over = await page.evaluate(() => { const s = document.querySelector('.op-stage'); return Math.max(s.scrollHeight - s.clientHeight, document.scrollingElement.scrollHeight - innerHeight); }), fits = over <= 0;
  await page.screenshot({ path: `${out}events-scheduled.png` });
  check('events: a signed-in rider schedules the chosen race for later; listed, with them in, the home page still unscrolled at 1280×760', /Race/.test(row) && /· 1 in/.test(row) && /In ✓/i.test(row) && fits, `${row.replace(/\s+/g, ' ')} · ${over} px over`);
  const ev = (await page.evaluate(() => fetch('/api/v1/events?kind=race').then(r => r.json()))).events.find(e => e.by === 'Eve e2e');
  const g = await (await context({ simple: true })).newPage();
  await g.goto(`${base}/?event=${ev?.id}`);
  // It shows whenever the event arrives (checked with the answer held back); a loaded machine once
  // took over 10 s to answer.
  const seen = await g.waitForSelector('.op-events li[data-focus]', { timeout: 20000 }).then(el => el.innerText(), () => '');
  const tab = await g.getAttribute('.op-modes [aria-selected=true]', 'data-mode').catch(() => null);
  check('events: its link shows it to someone else first, on the Race tab (no I\'m in signed out)', tab === 'race' && /Harbour Crit · 1 in/.test(seen) && !/I'm in/.test(seen), `${tab} · ${seen.replace(/\s+/g, ' ')}`);
  await g.context().close();
  // Starting in six minutes: open now, and Ride goes into its room, which has called the race. (On a
  // route of the race list: the API takes a race nowhere else.)
  const soon = await page.evaluate(async map => (await fetch('/api/v1/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, kind: 'race', distance: 2000, startAt: Date.now() + 6 * 60e3 }) })).status, GHOST_MAP);
  await page.reload(); await page.click('.op-modes [data-mode=race]');
  await page.click('.op-events li[data-open=true] .op-event-ride');
  const panel = await page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 30000 }).then(el => el.innerText(), () => '');
  await page.screenshot({ path: `${out}events-countdown.png` });
  check('events: a ride starting soon opens; its room counts down to the start, everyone there in it', soon === 201 && /^SCHEDULED RACE/.test(panel) && /\b[56]:\d\d\b/.test(panel) && /everyone here is in/.test(panel), `${soon} · ${panel.replace(/\s+/g, ' ')}`);
  const gone = await page.evaluate(email => fetch('/api/v1/me', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmEmail: email }) }).then(r => r.status), email);
  const left = (await page.evaluate(() => fetch('/api/v1/events?kind=race').then(r => r.json()))).events.filter(e => e.by === 'Eve e2e').length;
  check('events: the test account deleted, its rides with it', gone === 204 && left === 0, `${gone} · ${left} left`);
  await c.close();
});


// Quick races: Race on the home page rides in a room of the race's own, the pack racing; a second
// rider who picks the same race within half a minute lines up in the same room. A guest's Race
// button signs them in first.
await section('quick race', async () => {
  const guest = await (await context({ simple: true })).newPage();
  await guest.goto(`${base}/`); await guest.click('.op-modes [data-mode=race]');
  const label = await guest.$eval('.op-launch strong', el => el.textContent);
  await guest.click('.op-launch');
  const signIn = await guest.waitForURL(/\/profile\/account/, { timeout: 8000 }).then(() => true, () => false);
  check('quick race: a guest\'s Race button says to sign in, and leads there', label === 'SIGN IN TO RACE' && signIn, `${label} · ${guest.url()}`);
  await guest.context().close();
  const pick = async name => {
    const r = await racer(name, { 'op:pack': 'steady' });
    await r.page.click(`.op-rail-row:has-text("${LISTED}")`).catch(() => {});
    await r.page.click('.op-modes [data-mode=race]');
    await r.page.click('.op-launch');
    await r.page.waitForURL(/\/play\?/);
    return { ...r, room: new URL(r.page.url()).searchParams.get('room') ?? '' };
  };
  // Both pick it inside its 25 s to join, then look.
  const a = await pick('Quinn e2e'), b = await pick('Remy e2e');
  const counting = await a.page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 30000 }).then(el => el.innerText(), () => '');
  check('quick race: Race rides in a room of its own, counting down as any race; the next rider in the same room', /^race[a-z0-9]{10}$/.test(a.room) && b.room === a.room && /^RACE ·/.test(counting) && /You're in/.test(counting), `${a.room} ${b.room} · ${counting.replace(/\s+/g, ' ')}`);
  const racing = await b.page.waitForSelector('.race-panel[data-phase=racing]', { timeout: 60000 }).then(el => el.innerText(), () => '');
  await b.page.screenshot({ path: `${out}quick-race.png` });
  check('quick race: both race, with the pack', /OF 7\b/.test(racing), racing.replace(/\s+/g, ' '));
  await a.gone(); await b.gone(); await a.ctx.close(); await b.ctx.close();
});

// A time trial from the home page: its own quick race room, said so on the button, in the countdown
// and while racing (the room's race is one: nobody drafts in it).
await section('time trial', async () => {
  const r = await racer('Tess e2e', { 'op:pack': 'steady' });
  await r.page.click(`.op-rail-row:has-text("${LISTED}")`).catch(() => {});
  await r.page.click('.op-modes [data-mode=race]');
  await r.page.getByRole('radiogroup', { name: 'Race kind' }).getByRole('radio', { name: 'Time trial' }).click();
  const label = await r.page.$eval('.op-launch strong', el => el.textContent), note = await r.page.$eval('.op-mode .op-mode-note', el => el.textContent);
  await r.page.click('.op-launch');
  await r.page.waitForURL(/\/play\?/);
  const url = new URL(r.page.url());
  const counting = await r.page.waitForSelector('.race-panel[data-phase=countdown]', { timeout: 30000 }).then(el => el.innerText(), () => '');
  check('time trial: chosen at home, its own room, the countdown says no one drafts', label === 'START TIME TRIAL' && /^No one drafts: you ride alone against the clock\. Its own room/.test(note) && /^race[a-z0-9]{10}$/.test(url.searchParams.get('room') ?? '') && /^TIME TRIAL ·/.test(counting) && /no one drafts: you ride alone/.test(counting), `${label} · ${note.slice(0, 50)} · ${url.search} · ${counting.replace(/\s+/g, ' ')}`);
  const racing = await r.page.waitForSelector('.race-panel[data-phase=racing]', { timeout: 60000 }).then(el => el.innerText(), () => '');
  check('time trial: racing, the panel says it is one', /^TIME TRIAL · \d+(ST|ND|RD|TH) OF \d+/.test(racing), racing.replace(/\s+/g, ' '));
  await r.gone(); await r.ctx.close();
});

// 4. Simple mode: no WebGL, a large map, the rider rides.
await section('simple mode', async () => {
  const simple = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await simple.addInitScript(() => { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); });
  const sp = await simple.newPage();
  await sp.goto(`${base}/play?map=${MAP}`);
  check('simple: a large map, no 3D canvas, no loading screen', await sp.waitForSelector('.simple-map canvas', { timeout: 30000 }).then(async () => !(await sp.$('.r3f-canvas')) && !(await sp.$('.op-loading')), () => false));
  await sp.click('body', { position: { x: 640, y: 360 } });
  await sp.keyboard.down('w'); await sp.waitForTimeout(4000); await sp.keyboard.up('w');
  const speed = Number(await sp.$eval('.ride-stat-main .value', el => el.textContent));
  check('simple: the rider rides', speed > 5, `${speed} km/h`);
  await sp.screenshot({ path: `${out}simple.png` });
  await simple.close();
});

// 8. Power match and spin-down on the setup screen: pedals, and a trainer that reads 5% low and
// offers the FTMS spin-down (mocked Bluetooth).
await section('power match and spin-down', async () => {
  const bt = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB' });
  await bt.addInitScript(() => {
    localStorage.setItem('op:onboarded', '1');
    const writes = [];
    class Char extends EventTarget {
      value = new DataView(new ArrayBuffer(8)); started = false;
      async startNotifications() { this.started = true; return this; } async stopNotifications() { this.started = false; return this; } async readValue() { return this.value; }
      async writeValueWithResponse(bytes) { const d = [...bytes]; writes.push(d); setTimeout(() => this.emit(d[0] === 0x13 ? [128, 0x13, 1, 0xa0, 0x0f, 0x28, 0x23] : [128, d[0], 1]), 0); }
      emit(bytes) { if (!this.started) return; this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    }
    const device = (id, name, services) => { const d = new EventTarget(); d.id = id; d.name = name; d.gatt = { connected: false, connect: async () => { d.gatt.connected = true; return d.gatt; }, disconnect: () => { d.gatt.connected = false; d.dispatchEvent(new Event('gattserverdisconnected')); }, getPrimaryService: async s => { const c = services.get(s); if (!c) throw new Error('absent'); return { getCharacteristic: async k => { const x = c.get(k); if (!x) throw new Error('absent'); return x; } }; } }; return d; };
    const power = new Char(), pFeature = new Char(), bike = new Char(), feature = new Char(), control = new Char(), status = new Char();
    feature.value.setUint32(0, (1 << 14) | 2, true); feature.value.setUint32(4, (1 << 13) | 8 | (1 << 15), true);
    const meter = device('meter', 'Pedals', new Map([[0x1818, new Map([[0x2a63, power], [0x2a65, pFeature]])]]));
    const trainer = device('trainer', 'Trainer', new Map([[0x1826, new Map([[0x2ad2, bike], [0x2acc, feature], [0x2ad9, control], [0x2ada, status]])]]));
    const send = () => { const p = new Uint8Array(4); new DataView(p.buffer).setInt16(2, 210, true); power.emit(p); const b = new Uint8Array(8), v = new DataView(b.buffer); v.setUint16(0, 0x44, true); v.setUint16(2, 3000, true); v.setUint16(4, 180, true); v.setInt16(6, 200, true); bike.emit(b); };
    setInterval(send, 250);
    window.__bt = { writes, status };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [meter, trainer], requestDevice: async o => o.filters?.[0]?.services?.[0] === 0x1818 ? meter : trainer } });
  });
  const bp = await bt.newPage();
  await bp.goto(`${base}/`);
  await bp.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await bp.getByRole('button', { name: /Pair power$/ }).click(); await bp.locator('[data-device-id="meter"]').waitFor();
  await bp.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await bp.getByRole('button', { name: /Pair trainer control$/ }).click(); await bp.locator('[data-device-id="trainer"]').waitFor();
  await bp.getByLabel('Resistance mode', { exact: true }).selectOption('erg');
  const matched = await bp.waitForSelector('.control-match:has-text("Targets follow")', { timeout: 25000 }).then(el => el.innerText(), () => '');
  const sent = await bp.evaluate(() => window.__bt.writes.filter(w => w[0] === 5).map(w => w[1] | (w[2] << 8)).at(-1));
  check('power match: ERG 150 W on the pedals sends a trainer reading 5% low 143 W', /Targets follow Pedals · the trainer reads 5% low/.test(matched) && sent === 143, `${matched} · ${sent} W`);
  await bp.locator('.resistance-panel').screenshot({ path: `${out}power-match.png` });
  await bp.getByRole('button', { name: 'Calibrate trainer (spin-down)' }).click();
  const speedUp = await bp.waitForSelector('.spin-down[data-step=speed-up]', { timeout: 5000 }).then(el => el.innerText(), () => '');
  await bp.evaluate(() => window.__bt.status.emit([0x14, 4]));
  const coast = await bp.waitForSelector('.spin-down[data-step=coast]', { timeout: 3000 }).then(() => true, () => false);
  await bp.evaluate(() => window.__bt.status.emit([0x14, 2]));
  const done = await bp.waitForSelector('.spin-down[data-step=done]', { timeout: 3000 }).then(() => true, () => false);
  check('spin-down: speed up past the band, coast, calibrated', /Pedal up past 90 km\/h/.test(speedUp) && /30 km\/h/.test(speedUp) && coast && done, speedUp.replace(/\s+/g, ' '));
  await bp.locator('.resistance-panel').screenshot({ path: `${out}spin-down.png` });
  await bt.close();
});

// 9. A basic trainer: choose it, pair a speed sensor for power, and ride on estimated watts
// (a 700×25C tyre at 30 km/h on a Kinetic Road Machine is 222 W).
await section('basic trainer', async () => {
  const basic = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB' });
  await basic.addInitScript(() => {
    localStorage.setItem('op:onboarded', '1');
    class Char extends EventTarget {
      value = new DataView(new ArrayBuffer(8)); started = false;
      async startNotifications() { this.started = true; return this; } async stopNotifications() { this.started = false; return this; } async readValue() { return this.value; }
      emit(bytes) { if (!this.started) return; this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    }
    const csc = new Char(), feature = new Char(); feature.value.setUint16(0, 1, true);
    const sensor = new EventTarget(); sensor.id = 'speed'; sensor.name = 'Speed sensor';
    sensor.gatt = { connected: false, connect: async () => { sensor.gatt.connected = true; return sensor.gatt; }, disconnect: () => { sensor.gatt.connected = false; }, getPrimaryService: async s => { if (s !== 0x1816) throw new Error('absent'); return { getCharacteristic: async k => k === 0x2a5b ? csc : k === 0x2a5c ? feature : Promise.reject(new Error('absent')) }; } };
    let revs = 0, time = 0;
    setInterval(() => { revs++; time = (time + 259) % 65536; const b = new Uint8Array(7), v = new DataView(b.buffer); b[0] = 1; v.setUint32(1, revs, true); v.setUint16(5, time, true); csc.emit([...b]); }, 250);
    window.__filters = [];
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [sensor], requestDevice: async o => { window.__filters.push(o.filters); return sensor; } } });
  });
  const kp = await basic.newPage();
  await kp.goto(`${base}/`);
  await kp.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await kp.locator('.basic-trainer summary').click();
  await kp.getByLabel('Basic trainer', { exact: true }).selectOption('kinetic-fluid');
  await kp.getByRole('button', { name: /Pair power$/ }).click();
  const row = await kp.waitForSelector('[data-device-id="speed"]', { timeout: 8000 }).then(() => kp.waitForFunction(() => /22\d W/.test(document.querySelector('[data-device-id="speed"]')?.textContent ?? ''), null, { timeout: 8000 }).then(() => kp.locator('[data-device-id="speed"]').innerText()), () => '');
  const askedForSpeed = await kp.evaluate(() => JSON.stringify(window.__filters).includes('6166'));
  check('basic trainer: a speed sensor gives the curve\'s watts, marked estimated', /22[12] W/.test(row) && /estimated power/i.test(row) && askedForSpeed, row.replace(/\s+/g, ' '));
  await kp.locator('.setup-dialog').screenshot({ path: `${out}basic-trainer.png` });
  await basic.close();
});


// 11. The week's planned workouts (a signed-in rider with intervals.icu; the API mocked): today's
// first, the others by weekday, any of them rideable now.
await section('planned workouts', async () => {
  const plan = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await plan.addInitScript(() => { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); });
  const zwo = '<workout_file><name>x</name><workout><SteadyState Duration="600" Power="0.9"/></workout></workout_file>';
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00`; };
  let asked = '';
  await plan.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: {}, progress: {} } }));
  await plan.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  // (The ride asks the account for your segment times too: none, for this made-up session.)
  await plan.route('**/api/v1/me/segments**', r => r.fulfill({ json: { efforts: [] } }));
  await plan.route('**/api/v1/me/connections/intervals/planned**', r => { asked = r.request().url(); r.fulfill({ json: { workouts: [
    { id: '1', name: 'Sweet spot 3x10', date: day(0), filename: 'a.zwo', file: zwo }, { id: '2', name: 'Threshold 2x20', date: day(2), filename: 'b.zwo', file: zwo } ] } }); });
  const wp = await plan.newPage();
  await wp.goto(`${base}/play?map=${MAP}`);
  await wp.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await wp.keyboard.press('Escape'); await wp.waitForSelector('.ride-menu');
  await wp.getByRole('tab', { name: 'Workout' }).click();
  await wp.waitForFunction(() => document.querySelectorAll('select[aria-label="Workout"] optgroup[label*="intervals.icu"]').length >= 2, null, { timeout: 8000 }).catch(() => {});
  const groups = await wp.$$eval('select[aria-label="Workout"] optgroup[label*="intervals.icu"]', gs => gs.map(g => `${g.label}: ${[...g.children].map(o => o.textContent).join(', ')}`));
  // Then the built-ins, by kind of work; the FTP tests last.
  const kinds = await wp.$$eval('select[aria-label="Workout"] optgroup:not([label*="intervals.icu"])', gs => gs.map(g => `${g.label}: ${[...g.children].map(o => o.textContent).join(', ')}`));
  check('workouts: the ride menu lists them by kind of work', kinds.length === 7 && /^Endurance: Endurance 45, Endurance 1 h,/.test(kinds[0]) && kinds[6] === 'Tests: Ramp test · find your FTP, 20-minute FTP test, 3 + 12 minute test', kinds.map(k => k.slice(0, 40)).join(' | '));
  await wp.selectOption('select[aria-label="Workout"]', 'planned-2'); await wp.keyboard.press('Escape');
  const riding = await wp.waitForSelector('.hud-workout', { timeout: 5000 }).then(el => el.innerText(), () => '');
  check('planned: the week from intervals.icu, today first, another day\'s rideable now', /days=7/.test(asked) && groups.length === 2 && /^Today.*Sweet spot/.test(groups[0]) && /^This week.*· Threshold 2x20/.test(groups[1]) && /left\s*(10:00|9:5\d)/i.test(riding), `${groups.join(' | ')} · ${riding.replace(/\s+/g, ' ').slice(0, 40)}`);
  await plan.close();
});

// 11b. Own colours: a free account picks from the presets; a paid one mixes its own (the session
// mocked, its plan saying which).
await section('own colours', async () => {
  const seen = {};
  for (const [tier, customLooks] of [['free', false], ['paid', true]]) {
    const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await c.addInitScript(() => { localStorage.setItem('op:onboarded', '1'); });
    await c.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: { customLooks }, totals: {}, progress: { level: 2, xp: 400, nextLevelXp: 900 } } }));
    await c.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
    const p = await c.newPage();
    await p.goto(`${base}/profile/rider`);
    await p.waitForSelector('.look-picker .look-custom-toggle', { timeout: 30000 });
    await p.click('.look-picker [role=tab]:has-text("Bike")');
    await p.click('.look-picker .look-custom-toggle');
    await p.waitForTimeout(300);
    seen[tier] = await p.evaluate(() => ({ locked: document.querySelector('.look-custom-toggle')?.hasAttribute('data-locked'), colours: document.querySelectorAll('.look-picker input[type=color]').length }));
    await c.close();
  }
  check('own colours: free picks presets, paid mixes its own', seen.free.locked && !seen.free.colours && !seen.paid.locked && seen.paid.colours >= 2, JSON.stringify(seen));
});

// 12. Ride photos: P takes one of the 3D view (a real frame, not a blank canvas); the summary shows
// it and makes the ride card, a 1080×1350 PNG.
await section('ride photos', async () => {
  const cam = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, locale: 'en-GB' });
  await cam.addInitScript(() => localStorage.setItem('op:onboarded', '1'));
  const cp = await cam.newPage();
  await ride(cp);
  await cp.click('body', { position: { x: 640, y: 400 } });
  await cp.keyboard.down('w'); await cp.waitForTimeout(2500); await cp.keyboard.press('KeyP'); await cp.waitForTimeout(1200); await cp.keyboard.up('w');
  await cp.keyboard.press('Escape'); await cp.waitForSelector('.ride-menu');
  await cp.getByRole('button', { name: /End ride/ }).click();
  await cp.waitForSelector('.ride-photos-strip img', { timeout: 5000 }).catch(() => {});
  const shot = await cp.$eval('.ride-photos-strip img', async img => { await img.decode(); const c = document.createElement('canvas'); c.width = 64; c.height = 40; const g = c.getContext('2d'); g.drawImage(img, 0, 0, 64, 40); const d = g.getImageData(0, 0, 64, 40).data; let s = 0, q = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; s += l; q += l * l; n++; } const m = s / n; return { label: img.alt, w: img.naturalWidth, sd: Math.sqrt(q / n - m * m) }; }).catch(() => null);
  const [card] = await Promise.all([cp.waitForEvent('download', { timeout: 10000 }).catch(() => null), cp.getByRole('button', { name: 'Ride card ↗' }).click()]);
  if (card) await card.saveAs(`${out}ride-card.png`);
  // The saved file's own size (a PNG's header: width and height at bytes 16 and 20).
  const size = card ? await card.path().then(f => { const b = readFileSync(f); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; }, e => `unread: ${e.message}`) : '';
  check('photos: P takes a real frame; the ride card is made, 1080×1350', shot?.label === 'Photo' && shot.w === 1280 && shot.sd > 8 && !!card && /\.png$/.test(card.suggestedFilename()) && size === '1080x1350', `${JSON.stringify(shot)} · ${card?.suggestedFilename()} ${size}`);
  await cam.close();
});

// 13. Keep together in a private room (simple mode, two riders): one pedals, one sits still; with
// it on, the room tows the still one along and holds the other back, and both menus show it.
await section('keep together', async () => {
  const code = Array.from({ length: 8 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');
  // Riding together in a private room is for accounts: each signs in first.
  const accounts = [], rider = async () => { const m = await racer(`Together ${accounts.length + 1} e2e`, { 'op:pack': 'off' }, { meter: false }); accounts.push(m); await m.page.goto(`${base}/play?map=${MAP}&room=${code}`); await m.page.waitForSelector('.simple-map canvas', { timeout: 30000 }); return m.page; };
  const ka = await rider(), kb = await rider();
  const kmh = p => p.$eval('.ride-stat-main .value', el => Number(el.textContent));
  await ka.click('body', { position: { x: 550, y: 380 } }); await ka.keyboard.down('w'); await ka.waitForTimeout(5000);
  const apart = await kmh(kb);
  await ka.keyboard.press('Escape'); await ka.waitForSelector('.ride-menu');
  await ka.getByLabel('Keep everyone together').click();
  const confirmed = await ka.waitForFunction(() => document.querySelector('.together-check input')?.checked, null, { timeout: 3000 }).then(() => true, () => false);
  await ka.keyboard.press('Escape'); await ka.click('body', { position: { x: 550, y: 380 } }); await ka.keyboard.down('w');
  await kb.waitForTimeout(7000);
  const towed = await kmh(kb);
  await kb.keyboard.press('Escape'); await kb.waitForSelector('.ride-menu');
  const seen = await kb.getByLabel('Keep everyone together').isChecked();
  check('together: a private room tows the still rider along, for everyone', apart < 1 && confirmed && towed > 6 && seen, `idle ${apart} → ${towed} km/h, confirmed ${confirmed}, seen ${seen}`);
  await ka.keyboard.up('w'); for (const m of accounts) await m.gone();
  await ka.context().close(); await kb.context().close();
});

// 13b. The draft and the burning watts (the steady pack around a keyboard rider): on the wheel, the
// grade card says the draft it gives in its own type, the power green; an attack (Shift) sets the
// watts on fire, and the fire dies down after it.
await section('draft and fire', async () => {
  const page = await (await context()).newPage();
  await ride(page);
  await page.click('body', { position: { x: 640, y: 400 } }); await page.keyboard.down('w');
  // The grade card's draft (nothing over the wheel's head any more: it was too small to read there).
  const draft = () => page.evaluate(() => ({ text: document.querySelector('.hud-grade .grade-draft')?.textContent ?? '', size: parseFloat(getComputedStyle(document.querySelector('.hud-grade .grade-draft .value') ?? document.body).fontSize), green: !!document.querySelector('.ride-power .value[data-draft]'), overhead: [...document.querySelectorAll('.overhead-tag')].some(t => !t.dataset.tone?.startsWith('ghost') && t.offsetParent) }));
  let drafted = null;
  // The steady pack waits up the road for the rider to join it: up to a minute and a half to the first wheel.
  for (let i = 0; i < 225 && !drafted; i++) {
    const d = await draft();
    if (/^DRAFT\s*\d+%$/.test(d.text)) drafted = d;
    else await page.waitForTimeout(400);
  }
  await page.screenshot({ path: `${out}draft-card.png` });
  check('draft: on the wheel, the grade card says the draft it gives in its big type, the power reads green, nothing over the wheel', !!drafted && drafted.size >= 20 && drafted.green && !drafted.overhead, JSON.stringify(drafted));
  check('draft: no power zone on the keyboard (game watts)', !(await page.$('.ride-zone')));
  await page.keyboard.down('Shift');
  const alight = await page.waitForFunction(() => document.querySelector('.ride-power')?.dataset.heat === 'blaze', null, { timeout: 4000 }).then(() => true, () => false);
  const painted = await page.$eval('.ride-power-fire', cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  // Stopping (the watts under 60 % of threshold) puts it out at once: well within OUT_S's 0.6 s to
  // nothing plus the watts falling, where the easing fade (FALL_S) took 2.8 s.
  await page.keyboard.up('Shift'); await page.keyboard.up('w');
  const stopped = Date.now();
  const outAfter = await page.waitForFunction(() => !document.querySelector('.ride-power')?.dataset.heat, null, { timeout: 5000 }).then(() => (Date.now() - stopped) / 1000, () => null);
  check('fire: an attack sets the watts alight, and stopping puts it out at once', alight && painted > 500 && outAfter !== null && outAfter < 1.2, `alight ${alight}, ${painted} px of fire, out ${outAfter === null ? 'never' : `in ${outAfter.toFixed(2)} s`}`);
  await page.context().close();
});

// 14. A group workout in a private room: the host picks it "together", both ride the same step on
// the room's clock; the host's pause and skip move gStart; the other leaves alone; the gHost stops it.
await section('group workout', async () => {
  const gcode = Array.from({ length: 8 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');
  // Riding together in a private room is for accounts: each signs in first.
  const gAccounts = [], gMember = async () => { const m = await racer(`Group ${gAccounts.length + 1} e2e`, { 'op:pack': 'off' }, { meter: false }); gAccounts.push(m); await m.page.goto(`${base}/play?map=${MAP}&room=${gcode}`); await m.page.waitForSelector('.simple-map canvas', { timeout: 30000 }); return m.page; };
  const gHost = await gMember(), gMate = await gMember();
  // "Ride it together" is offered once the host sees someone else in the room.
  await gHost.waitForFunction(() => document.querySelectorAll('.hud-nearby-row:not(.is-me)').length > 0, null, { timeout: 10000 });
  // The card's numbers (no small print on it: a paused group says so where Left is), and who leads.
  const gLine = async p => (await p.$('.hud-workout .workout-now')) ? `${(await p.innerText('.hud-workout .workout-now')).replace(/\s+/g, ' ')}${(await p.$('.hud-workout [aria-label="Pause the group"], .hud-workout [aria-label="Resume the group"]')) ? ' · leads' : ''}` : 'none';
  await gHost.keyboard.press('Escape'); await gHost.waitForSelector('.ride-menu');
  await gHost.getByRole('tab', { name: 'Workout' }).click();
  await gHost.selectOption('select[aria-label="Workout"]', 'sweet-spot-3x10');
  await gMate.waitForSelector('.hud-workout', { timeout: 5000 }).catch(() => {});
  await gHost.waitForTimeout(1200);
  const gStart = [await gLine(gHost), await gLine(gMate)];
  await gHost.getByRole('button', { name: 'Pause the group' }).click(); await gHost.getByRole('button', { name: 'On one step' }).click(); await gMate.waitForTimeout(1200);
  const gSkip = [await gLine(gHost), await gLine(gMate)];
  await gMate.getByRole('button', { name: 'Leave' }).click(); await gHost.getByRole('button', { name: 'Resume the group' }).click(); await gHost.waitForTimeout(1200);
  const gLeft = [await gLine(gHost), await gLine(gMate)];
  await gHost.locator('.hud-workout footer button', { hasText: 'Stop' }).click(); await gHost.waitForTimeout(800);
  const gStop = await gLine(gHost);
  const gSame = gStart[0].replace(' · leads', '') === gStart[1];
  check('group workout: one clock for the room, the host leads, the others can leave', /^HOLD \d+ ?W LEFT \d+:\d\d.* · leads$/.test(gStart[0]) && gSame && /PAUSED 10:00/.test(gSkip[0]) && gSkip[0] === `${gSkip[1]} · leads` && /LEFT 9:5\d/.test(gLeft[0]) && gLeft[1] === 'none' && gStop === 'none', JSON.stringify({ gStart, gSkip, gLeft, gStop }));
  for (const m of gAccounts) await m.gone();
  await gHost.context().close(); await gMate.context().close();
});

// 15. Riding by heart rate: ERG with a heart below its target raises the watts, slowly, and says so.
await section('heart rate', async () => {
  const hrc = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB' });
await hrc.addInitScript(() => {
  localStorage.setItem('op:onboarded', '1');
  class Char extends EventTarget { value = new DataView(new ArrayBuffer(8)); started = false; async startNotifications() { this.started = true; return this; } async stopNotifications() { return this; } async readValue() { return this.value; } async writeValueWithResponse(b) { const d = [...b]; setTimeout(() => this.emit([128, d[0], 1]), 0); } emit(b) { if (!this.started) return; this.value = new DataView(Uint8Array.from(b).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); } }
  const bike = new Char(), feature = new Char(), control = new Char(), hr = new Char();
  feature.value.setUint32(0, (1 << 14) | 2, true); feature.value.setUint32(4, (1 << 13) | 8, true);
  const t = new EventTarget(); t.id = 'trainer'; t.name = 'Trainer';
  const svc = new Map([[0x1826, new Map([[0x2ad2, bike], [0x2acc, feature], [0x2ad9, control]])], [0x180d, new Map([[0x2a37, hr]])]]);
  t.gatt = { connected: false, connect: async () => { t.gatt.connected = true; return t.gatt; }, disconnect: () => {}, getPrimaryService: async s => { const c = svc.get(s); if (!c) throw new Error('absent'); return { getCharacteristic: async k => { const x = c.get(k); if (!x) throw new Error('absent'); return x; } }; } };
  setInterval(() => { const b = new Uint8Array(8), v = new DataView(b.buffer); v.setUint16(0, 0x44, true); v.setUint16(2, 3000, true); v.setUint16(4, 180, true); v.setInt16(6, 150, true); bike.emit([...b]); hr.emit([0, 120]); }, 250);
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [t], requestDevice: async () => t } });
});
  const hp2 = await hrc.newPage();
  await hp2.goto(`${base}/`);
  await hp2.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await hp2.getByRole('navigation', { name: 'Device roles' }).getByRole('button', { name: 'Resistance', exact: true }).click();
  await hp2.getByRole('button', { name: /Pair trainer control$/ }).click(); await hp2.locator('[data-device-id="trainer"]').waitFor();
  await hp2.getByLabel('Resistance mode', { exact: true }).selectOption('erg');
  await hp2.getByLabel('Hold a heart rate instead').check();
  const held = await hp2.waitForFunction(() => /Holding 135 bpm · now 120/.test(document.querySelector('.control-live span')?.textContent ?? ''), null, { timeout: 5000 }).then(() => true, () => false);
  check('heart rate: ERG holds a heart-rate target', held && !(await hp2.$('input[aria-label="ERG target power"]')) && !!(await hp2.$('input[aria-label="Heart-rate target"]')));
  await hrc.close();
});

// 16. Riding without seeing the screen: I says the ride's numbers (speech stubbed to listen).
await section('speech', async () => {
  const say = await browser.newContext({ viewport: { width: 1100, height: 760 }, locale: 'en-GB' });
  await say.addInitScript(() => {
    localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple');
    window.__said = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak: u => window.__said.push(u.text), cancel() {}, getVoices: () => [] } });
  });
  const sp2 = await say.newPage();
  await sp2.goto(`${base}/play?map=${MAP}`); await sp2.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await sp2.click('body', { position: { x: 550, y: 380 } }); await sp2.keyboard.down('w'); await sp2.waitForTimeout(3000);
  await sp2.keyboard.press('KeyI'); await sp2.waitForTimeout(300); await sp2.keyboard.up('w');
  const said = await sp2.evaluate(() => window.__said.at(-1) ?? '');
  check('speech: I says the ride\'s numbers', /^\d+ watts, (up|down|flat).* k p h, \d+ metres\.$/.test(said) || /^\d+ watts, .*k p h, .*\.$/.test(said), said);
  await say.close();
});

// Calories: a trainer's 200 W for a 75 kg rider, on the HUD and in the summary, estimated from power.
// A free ride's word at a climb's foot (rideCue.ts): the climb, and on the keyboard (not the rider's
// legs) its height rather than a power to hold.
// (The keyboard's start hint shares the middle slot: these read the road's own cues.)
await section('ride cue', async () => {
  const c = await context(), p = await c.newPage();
  await p.goto(`${base}/play?map=lighthouse_hills&profile=1`);
  await p.waitForSelector('.op-loading', { state: 'detached', timeout: 120000 }).catch(() => {});
  await p.waitForFunction(() => !!window.__openpackProfile, null, { timeout: 30000 });
  let cue = '', foot = 0;
  for (let s = 0; s < 11700 && !cue; s += 40) {
    await p.evaluate(s => window.__openpackProfile.teleport(s), s);
    await p.waitForTimeout(320);
    cue = await p.$eval('.hud-workout-cue:not([data-start-hint])', e => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
    foot = s;
  }
  check('ride cue: a climb said at its foot, on the keyboard with its height (no watts)', /^Climb · [\d.]+ km · \d+ % \d+ M UP$/i.test(cue), cue || 'no cue');
  // On it, the grade card says how far to its top, in its own type (no kilometres painted up the road).
  await p.evaluate(s => window.__openpackProfile.teleport(s), foot + 200); await p.waitForTimeout(600);
  const top = await p.$eval('.hud-grade .grade-top', e => e.textContent.replace(/\s+/g, ' ')).catch(() => '');
  const done = await p.$eval('.hud-grade .grade-climb', e => Number(e.getAttribute('aria-valuenow'))).catch(() => -1);
  await p.screenshot({ path: `${out}climb-card.png` });
  check('ride cue: on a climb the grade card says the distance and height to its top, and a bar of what is done', /^TO TOP\s*[\d.]+ (k?m|mi)\s*↑ \d+ (m|ft)$/.test(top) && done >= 0 && done <= 100, `${top || 'none'} · ${done} %`);
  // Before it, on the flat: the climb coming, how far and how high.
  await p.evaluate(s => window.__openpackProfile.teleport(s), Math.max(0, foot - 500)); await p.waitForTimeout(600);
  const coming = await p.$eval('.hud-grade .grade-next', e => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
  check('ride cue: before a climb the grade card says it is coming, how far and how high', /^CLIMB IN\s*\d+ m\s*↑ \d+ m$/.test(coming), coming || 'none');
  // The ride's totals under the numbers: its time and distance; the climbing is the grade card's.
  const totalsRow = await p.$$eval('.hud-ride-stats [data-field=time] .label, .hud-ride-stats [data-field=distance] .label', els => els.map(e => e.textContent).join(' '));
  check('ride cue: the totals under the numbers are time and distance, the climbing left to the grade card', totalsRow === 'TIME DISTANCE', totalsRow);
  // Off it and onto it again (the next lap): said again, as the spoken cue is (after the first has
  // had its seconds: cues take turns).
  await p.$eval('.hud-workout-cue:not([data-start-hint])', e => { e.dataset.seen = '1'; }).catch(() => {});
  await p.evaluate(s => window.__openpackProfile.teleport(s), Math.max(0, foot - 300));
  await p.waitForTimeout(400);
  await p.evaluate(s => window.__openpackProfile.teleport(s), foot);
  const again = await p.waitForSelector('.hud-workout-cue:not([data-seen]):not([data-start-hint])', { timeout: 12000 }).then(e => e.innerText(), () => '');
  check('ride cue: the same climb said again riding onto it again', again.replace(/\s+/g, ' ') === cue, again.replace(/\s+/g, ' ') || 'not said again');
  // The menu up (the ride held): the cue goes with it.
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  const held = await p.waitForSelector('.hud-workout-cue:not([data-start-hint])', { state: 'detached', timeout: 2000 }).then(() => 'gone', () => 'still up');
  check('ride cue: gone when the ride is held (the menu up)', !again || held === 'gone', held);
  await c.close();
});

// A trainer (FTMS) that's always there, pedalling 200 W (or window.__fakeWatts) at 90 rpm.
function fakeTrainer() {
  if (!location.protocol.startsWith('http')) return;
  class Char extends EventTarget { value = new DataView(new ArrayBuffer(8)); started = false; async startNotifications() { this.started = true; return this; } async stopNotifications() { return this; } async readValue() { return this.value; } async writeValueWithResponse(b) { const d = [...b]; setTimeout(() => this.emit([128, d[0], 1]), 0); } emit(b) { if (!this.started) return; this.value = new DataView(Uint8Array.from(b).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); } }
  const bike = new Char(), feature = new Char(), control = new Char();
  feature.value.setUint32(0, (1 << 14) | 2, true); feature.value.setUint32(4, (1 << 13) | 8, true);
  const t = new EventTarget(); t.id = 'trainer'; t.name = 'Trainer';
  const svc = new Map([[0x1826, new Map([[0x2ad2, bike], [0x2acc, feature], [0x2ad9, control]])]]);
  t.gatt = { connected: false, connect: async () => { t.gatt.connected = true; return t.gatt; }, disconnect: () => {}, getPrimaryService: async s => { const c = svc.get(s); if (!c) throw new Error('absent'); return { getCharacteristic: async k => { const x = c.get(k); if (!x) throw new Error('absent'); return x; } }; } };
  setInterval(() => { const b = new Uint8Array(8), v = new DataView(b.buffer); v.setUint16(0, 0x44, true); v.setUint16(2, 3000, true); v.setUint16(4, 180, true); v.setInt16(6, window.__fakeWatts ?? 200, true); bike.emit([...b]); }, 250);
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getDevices: async () => [t], requestDevice: async () => t } });
}
/** Pairs the fake trainer from home, then rides `map` in the simple view. */
async function rideOnTrainer(p, map) {
  await p.goto(`${base}/`);
  await p.getByRole('button', { name: /^Power:.*Manage$/ }).click();
  await p.getByRole('button', { name: /Pair power$/ }).click(); await p.locator('[data-device-id="trainer"]').waitFor();
  await p.keyboard.press('Escape');
  await p.evaluate(map => { history.pushState(null, '', `/play?map=${map}`); dispatchEvent(new PopStateEvent('popstate')); }, map);
  await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
}

// A long lap's quarter (68 km Fjord Fondo): said riding through it, with how far to go; not on a
// jump past it.
await section('ride cue quarter', async () => {
  const c = await context({ storage: { 'op:hud': JSON.stringify({ fields: ['lap'] }) } }), p = await c.newPage();
  await p.goto(`${base}/play?map=fjord_fondo&profile=1`);
  await p.waitForSelector('.op-loading', { state: 'detached', timeout: 150000 }).catch(() => {});
  await p.waitForFunction(() => !!window.__openpackProfile, null, { timeout: 30000 });
  const km = Number(await p.$eval('.ride-stat[data-field=lap] .value', e => e.textContent));
  const go = async share => { await p.evaluate(s => window.__openpackProfile.teleport(s), share * km * 1000); await p.waitForTimeout(300); return p.$eval('.hud-workout-cue:not([data-start-hint])', e => e.innerText.replace(/\s+/g, ' ')).catch(() => ''); };
  // Jumped from the start to a third: nothing said.
  const jumped = await go(.33);
  let cue = '';
  await go(.48);
  for (let share = .48; share < .53 && !cue; share += .003) cue = await go(share);
  check('ride cue: a long lap\'s halfway said riding through it (not on a jump past a quarter), with how far to go', km > 60 && !jumped && /^Halfway · 3\d km to go$/i.test(cue), `${km} km · jumped: ${jumped || '-'} · ${cue || 'no cue'}`);
  await c.close();
});

// W′ running low on the rider's own model (CP 100 W, W′ 3 kJ: at 200 W, under a quarter in about
// 23 s, 3 % a second): said in the middle, with the power to ease under.
await section('ride cue W′', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB' }); c.setDefaultTimeout(15000);
  await c.addInitScript(() => { if (location.protocol.startsWith('http')) { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:weight', '75'); } });
  await c.addInitScript(fakeTrainer);
  // The account's other calls answered (a 401 from the server would sign the rider out).
  await c.route('**/api/v1/me/**', r => r.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No such endpoint.' } } }));
  await c.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: { rides: 8, movingSeconds: 28800, distanceMeters: 240000, climbMeters: 1800, energyKilojoules: 5600 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 1, bestStreak: 2, badges: [] } } }));
  await c.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  await c.route('**/api/v1/me/fitness**', r => r.fulfill({ json: { rides: 8, curve90: [], curveAll: [], pmc: [], model: { cp: 100, wPrime: 3000, pmax: 600, eftp: 0, cpSee: 1, wPrimeSee: 100, cpSeePct: 1, wPrimeSeePct: 3, ok: true, points: [] } } }));
  const p = await c.newPage();
  await rideOnTrainer(p, 'desert_oval');
  // Only a timeout is a missing cue: a browser closed under the wait (a guard's stop) is the section's.
  const cue = await p.waitForSelector('.hud-workout-cue[data-tone=easy]', { timeout: 60000 }).then(e => e.innerText(), e => { if (e.name !== 'TimeoutError') throw e; return ''; });
  check('ride cue: W′ low on the rider\'s model, said with the power to ease under', /^W′ 2[1-5] % left\s+ease under 100 W and it comes back$/i.test(cue.trim()), cue.replace(/\s+/g, ' ') || 'no cue');
  await c.close();
});

// One trainer, two openpack tabs riding it: the first controls it; the second says the trainer is
// in another tab, sends nothing, and takes it by itself once the first tab closes.
await section('trainer two tabs', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB' }); c.setDefaultTimeout(15000);
  await c.addInitScript(() => { if (location.protocol.startsWith('http')) { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:weight', '75'); } });
  await c.addInitScript(fakeTrainer);
  const first = await c.newPage();
  await rideOnTrainer(first, 'desert_oval');
  await first.waitForTimeout(4000);
  const second = await c.newPage();
  await rideOnTrainer(second, 'desert_oval');
  const told = await second.waitForSelector('.hud-resistance[data-state=error]', { timeout: 15000 }).then(e => e.innerText(), () => '');
  const firstOk = !(await first.$('.hud-resistance[data-state=error]'));
  await first.close();
  // Taken: no resistance line left on the HUD (it shows only while resistance needs the rider).
  const took = await second.waitForFunction(() => !document.querySelector('.hud-resistance'), null, { timeout: 15000 }).then(() => 'took it', async () => `still: ${await second.$eval('.hud-resistance', e => e.innerText.replace(/\s+/g, ' ')).catch(() => '?')}`);
  check('trainer two tabs: the second says the trainer is in another tab, the first keeps it; the first closed, the second takes it', firstOk && /^Trainer in another tab/.test(told) && took === 'took it', `${firstOk ? 'first ok' : 'first in error'} · ${told.replace(/\s+/g, ' ') || 'nothing said'} · ${took}`);
  await c.close();
});

// The live coach (paid): the ride's seconds go to it with the road around the rider, and its word
// takes the middle of the screen; a free rider's ride sends nothing.
await section('live coach', async () => {
  const run = async (coached, off = false) => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB' }); c.setDefaultTimeout(15000);
    await c.addInitScript(off => { if (location.protocol.startsWith('http')) { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:weight', '75'); if (off) localStorage.setItem('op:hud', JSON.stringify({ coach: false })); } }, off);
    await c.addInitScript(fakeTrainer);
    await c.route('**/api/v1/me/**', r => r.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No such endpoint.' } } }));
    await c.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: coached ? { tier: 'paid', coach: true } : { tier: 'free' }, totals: { rides: 8 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 1, bestStreak: 2, badges: [] } } }));
    await c.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
    const calls = [];
    // Live answers bring the free ride's state (the coach's word held between calls).
    await c.route('**/api/v1/me/coach', r => { const body = r.request().postDataJSON(); calls.push(body); const next = body.from + body.seconds.length; r.fulfill({ json: { next, ...(body.live ? { state: { kind: 'harder', lo: 160, hi: 200, intent: 'steady', why: 'steady on the flat' } } : {}), ...(body.live && calls.length === 2 ? { cue: { kind: 'spin', big: 'Spin: 60 rpm', small: 'shift easier: 75-90 rpm takes the load off your legs', tone: 'info', say: 'Spin a little faster.' } } : {}) } }); });
    const p = await c.newPage();
    await rideOnTrainer(p, 'desert_oval');
    const cue = coached && !off ? await p.waitForSelector('.hud-workout-cue:not([data-start-hint])', { timeout: 20000 }).then(e => e.innerText(), () => '') : (await p.waitForTimeout(12000), '');
    const state = coached && !off ? await p.waitForSelector('.hud-coach', { timeout: 10000 }).then(async e => ({ text: (await e.innerText()).replace(/\s+/g, ' '), kind: await e.getAttribute('data-state'), inside: await e.evaluate(row => { const card = row.closest('.hud-ride-stats')?.getBoundingClientRect(), unit = row.querySelector('.unit')?.getBoundingClientRect(); return !!card && !!unit && unit.right <= card.right; }) }), () => null) : await p.$('.hud-coach');
    if (coached && !off) await p.screenshot({ path: `${out}coach-state.png` });
    await c.close();
    return { calls, cue, state };
  };
  const paid = await run(true), second = paid.calls.find(x => x.seconds.length)?.seconds.at(-1);
  check('live coach: a paid ride sends its seconds (measured power, cadence, heart, speed) and the road, every few seconds; the coach\'s word shows',
    paid.calls.length >= 2 && paid.calls[1].from === paid.calls[0].from + paid.calls[0].seconds.length && second?.p === 200 && second?.c === 90 && Number.isInteger(second?.t) && paid.calls[0].context.massKg > 75 && typeof paid.calls[0].context.control === 'string' && /^Spin: 60 rpm/i.test(paid.cue.trim()),
    JSON.stringify({ calls: paid.calls.map(x => [x.from, x.seconds.length, x.live]), second, context: paid.calls[0]?.context, cue: paid.cue.replace(/\s+/g, ' ') }));
  // The free ride's state: the road ahead (3 km in 100 m steps) and the ride asked for go with it; its
  // word shows under POWER in the card's type, with its band.
  const ahead = paid.calls.at(-1)?.context?.ahead;
  check('live coach: the road ahead and the ride asked for go to the coach; its state shows under POWER with its band', ahead?.stepM === 100 && ahead.grades.length === 30 && ahead.winds.length === 30 && paid.calls.at(-1).context.intent === 'auto' && paid.state?.kind === 'harder' && /^HARDER 160–200 W$/.test(paid.state.text) && paid.state.inside, JSON.stringify({ ahead: ahead && { stepM: ahead.stepM, n: ahead.grades.length }, intent: paid.calls.at(-1)?.context?.intent, state: paid.state }));
  const free = await run(false), quiet = await run(true, true);
  check('live coach: a free rider\'s ride sends nothing, nor a paid one with the coach turned off', free.calls.length === 0 && quiet.calls.length === 0 && !free.state && !quiet.state, `${free.calls.length} · ${quiet.calls.length} calls`);
});

// A new best, said once the effort is over: a minute at 400 W against the account's 250 W (from 8
// rides), then easy.
await section('ride cue best', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB' }); c.setDefaultTimeout(15000);
  await c.addInitScript(() => { if (location.protocol.startsWith('http')) { localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:weight', '75'); } });
  await c.addInitScript(fakeTrainer);
  await c.route('**/api/v1/me/**', r => r.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'No such endpoint.' } } }));
  await c.route('**/api/v1/session', r => r.fulfill({ json: { user: { id: 'u1', name: 'Ana', email: 'ana@example.com' }, plan: {}, totals: { rides: 8, movingSeconds: 28800, distanceMeters: 240000, climbMeters: 1800, energyKilojoules: 5600 }, progress: { xp: 900, level: 3, levelXp: 600, nextLevelXp: 1200, streakWeeks: 1, bestStreak: 2, badges: [] } } }));
  await c.route('**/api/v1/me/preferences', r => r.fulfill({ json: { preferences: {}, version: 1 } }));
  await c.route('**/api/v1/me/fitness**', r => r.fulfill({ json: { rides: 8, powerRides: 8, curve90: [], curveAll: [{ s: 60, w: 250 }, { s: 300, w: 220 }, { s: 1200, w: 200 }], pmc: [], model: { cp: 0, wPrime: 0, pmax: 0, eftp: 0, cpSee: 0, wPrimeSee: 0, cpSeePct: 0, wPrimeSeePct: 0, ok: false, points: [] } } }));
  const p = await c.newPage();
  await rideOnTrainer(p, 'desert_oval');
  await p.evaluate(() => { window.__fakeWatts = 400; });
  await p.waitForTimeout(66000);
  const during = await p.$eval('.hud-workout-cue:not([data-start-hint])', e => e.innerText).catch(() => '');
  await p.evaluate(() => { window.__fakeWatts = 100; });
  const cue = await p.waitForSelector('.hud-workout-cue[data-tone=go]', { timeout: 30000 }).then(e => e.innerText(), () => '');
  check('ride cue: a new best said once the effort is over (none while it goes on), against the account\'s bests', !/best/i.test(during) && /^New best · 1 min\s+4\d\d W, 1\d\d W over your old$/i.test(cue.trim()), `${during.replace(/\s+/g, ' ') || '-'} | ${cue.replace(/\s+/g, ' ') || 'no cue'}`);
  await c.close();
});

await section('calories', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB' }); c.setDefaultTimeout(15000);
  await c.addInitScript(() => {
    if (!location.protocol.startsWith('http')) return;
    localStorage.setItem('op:onboarded', '1'); localStorage.setItem('op:renderQuality', 'simple'); localStorage.setItem('op:weight', '75');
    localStorage.setItem('op:hud', JSON.stringify({ fields: ['kcal', 'hr', 'lap'] }));
  });
  await c.addInitScript(fakeTrainer);
  const p = await c.newPage();
  await rideOnTrainer(p, 'desert_oval');
  await p.waitForTimeout(12000);
  const field = await p.locator('.ride-stat[data-field=kcal]').innerText().then(t => t.replace(/\s+/g, ' '));
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  await p.getByRole('button', { name: /End ride/ }).click();
  // (The summary's other lines, a race's, the companion's for tomorrow, share the class.)
  const line = await p.locator('.ride-kcal', { hasText: 'kcal burned' }).innerText().catch(() => 'none'), honest = await p.locator('.ride-honesty').innerText().catch(() => '');
  // About 12 s at (2 W/kg × 75 + 200 / 0.24) W: 2.8 kcal.
  check('calories: from the trainer\'s power, on the HUD and in the summary', /CALORIES [23] kcal est\./.test(field) && /≈ [23] kcal burned · estimated from your power/.test(line) && /Too short to check/.test(honest), `${field} | ${line} | ${honest}`);
  await c.close();
});

// Home, All routes and Your rides: the home page carries no filters; All routes is its own page
// (search, time and terrain); a saved ride is in Your rides, continues from there, and deletes.
await section('routes and rides', async () => {
  const c = await context({ simple: true }), p = await c.newPage();
  await p.goto(`${base}/`); await p.waitForSelector('.op-rail-row');
  const home = await p.evaluate(() => ({ name: document.querySelector('.op-brand svg')?.getAttribute('aria-label'), riding: !!document.querySelector('.op-pill-live'), filters: !!document.querySelector('select[aria-label="Ride for"]'), rides: document.querySelector('.op-top a[aria-label="Your rides"]')?.getAttribute('href'), strip: !!document.querySelector('.op-saved-rides'), fitness: [...document.querySelectorAll('.op-secondary-row button')].some(b => /YOUR FITNESS/.test(b.textContent)) }));
  check('home: the logo alone on top (no riding count), your rides beside the account, no filters or saved rides; a guest no Your fitness (no account to read)', home.name === 'OpenPack' && !home.riding && !home.filters && !home.strip && home.rides === '/profile/rides' && !home.fitness, JSON.stringify(home));
  await p.locator('.op-rail-all').click(); await p.waitForURL(/\/routes$/); await p.waitForSelector('.routes-row');
  const total = await p.locator('.routes-row').count();
  await p.fill('.routes-search', 'fjord');
  const found = await p.locator('.routes-row').allInnerTexts();
  check('all routes: its own page; search narrows it', total > 3 && found.length > 0 && found.length < total && found.every(t => /fjord/i.test(t)), `${total} → ${found.length}`);
  await p.fill('.routes-search', '');
  await p.selectOption('select[aria-label="Ride for"]', '45');
  const fit = await p.locator('.routes-fit').first().innerText({ timeout: 10000 }).catch(() => '');
  check('all routes: ride for 45 min gives each route its laps and time', /(\d+ laps? · )?(\d+ min|\d h \d\d)/i.test(fit), fit);
  // No trainer paired: the times are the keyboard's riding alone (the room's 220 W at 75 kg), and the line says so.
  const basis = await p.locator('.routes-basis').innerText().catch(() => '');
  check('all routes: on the keyboard the times are the keyboard\'s, and say so', basis === 'Times on the keyboard, riding alone: 220 W.', basis);
  await p.selectOption('select[aria-label="Ride for"]', '0');
  // Ride from the list, save, and leave: the ride is in Your rides.
  await p.getByRole('button', { name: 'Ride Harbour Crit', exact: true }).click(); await p.waitForURL(/map=harbour_crit/);
  await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await p.click('body', { position: { x: 640, y: 400 } }); await p.keyboard.down('w'); await p.waitForTimeout(3000); await p.keyboard.up('w');
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  await p.click('button:has-text("Save ride")'); await p.waitForTimeout(800);
  await p.getByRole('button', { name: /^Home$/ }).click(); await p.waitForURL(u => new URL(u).pathname === '/');
  await p.locator('.op-top a[aria-label="Your rides"]').click(); await p.waitForURL(/\/rides$/);
  const row = p.locator('.rides-row', { hasText: 'Harbour Crit' });
  check('your rides: the saved ride is listed under Today', await row.first().waitFor({ timeout: 8000 }).then(() => true, () => false) && /^today$/i.test(await p.locator('.rides-day h2').first().innerText()));
  await p.getByRole('button', { name: 'Continue Harbour Crit' }).first().click();
  check('your rides: Continue picks the ride up on its route', await p.waitForURL(/map=harbour_crit&resume=/, { timeout: 8000 }).then(() => true, () => false), p.url());
  await p.waitForSelector('.simple-map canvas', { timeout: 30000 });
  await p.goBack(); await p.waitForURL(/\/rides$/); await row.first().waitFor();
  const before = await row.count();
  // A row is the ride's name, numbers and Continue (a word in the accent, no filled button on every
  // row); its .FIT and delete are on its page.
  const rowButtons = await row.first().locator('button').evaluateAll(bs => bs.map(b => ({ text: b.textContent.trim(), fill: getComputedStyle(b).backgroundColor })));
  check('your rides: a row is the ride and Continue as a word (no fill), its .FIT and delete on its page', rowButtons.length === 2 && rowButtons[1].text === 'Continue ▸' && rowButtons[1].fill === 'rgba(0, 0, 0, 0)', JSON.stringify(rowButtons));
  await row.first().locator('.rides-what').click(); await p.waitForSelector('.ride-detail-actions');
  await p.getByRole('button', { name: 'Delete Harbour Crit' }).click();
  await p.getByRole('button', { name: 'Confirm: delete this ride' }).click();
  await p.waitForTimeout(400);
  check('your rides: delete takes a second press, then the ride is gone', await row.count() === before - 1, `${before} → ${await row.count()}`);
  // The profile: the rider standing over his bike behind three tabs; the menus' music can be turned off, and stays off.
  await p.getByRole('tab', { name: 'Rider & bike' }).click(); await p.waitForURL(/\/profile\/rider$/);
  await p.waitForTimeout(1500);
  const stage = await p.evaluate(() => { const c = document.querySelector('.profile-stage canvas'); return !!c && c.width > 0; });
  const music = p.locator('.op-music'), wasOn = await music.getAttribute('aria-pressed');
  await music.click();
  const nowOff = await music.getAttribute('aria-pressed'), kept = await p.evaluate(() => localStorage.getItem('op:music'));
  check('profile: rider on stage, tabs by address; music off and remembered', stage && wasOn === 'true' && nowOff === 'false' && kept === 'off', JSON.stringify({ stage, wasOn, nowOff, kept }));
  await c.close();
});

// Mini view (Chrome's Document Picture-in-Picture): in any ride, keyboard too; keys pressed in the
// small window reach the ride.
await section('mini view', async () => {
  const c = await context({ simple: true });
  // The media session's handlers, seen (Chrome calls "enterpictureinpicture" itself when the rider
  // switches tabs; a test can't switch tabs, so it calls the handler from a real click).
  await c.addInitScript(() => {
    const handlers = window.__mediaHandlers = {};
    const set = navigator.mediaSession?.setActionHandler?.bind(navigator.mediaSession);
    if (set) navigator.mediaSession.setActionHandler = (action, fn) => { handlers[action] = fn; try { set(action, fn); } catch { /* not in this browser */ } };
  });
  const p = await c.newPage();
  await ride(p, '', true);
  if (!(await p.evaluate(() => 'documentPictureInPicture' in window))) { skip('mini view', 'no Document Picture-in-Picture in this browser'); await c.close(); return; }
  const isOpen = () => p.evaluate(() => !!documentPictureInPicture.window);
  // Riding with the ride's tab in front: no mini view, first key or not.
  await p.keyboard.down('KeyW');
  let v = 0; for (let i = 0; i < 16 && v <= 5; i++) { await p.waitForTimeout(500); v = await p.evaluate(() => Number(document.querySelector('.ride-stat-main .value')?.textContent ?? 0)); }
  await p.keyboard.up('KeyW');
  check('mini view: not open while the ride\'s tab is in front, pedalling or not', !(await p.$('.hud-mini-button')) && !(await isOpen()) && v > 5, `${v} km/h`);
  // Switching away (Chrome's own call): it opens, the numbers over the road profile; back, it closes.
  await p.evaluate(() => { const b = document.createElement('button'); b.id = 'leave-tab'; b.style.cssText = 'position:fixed;left:0;top:0;width:4px;height:4px;opacity:0;z-index:99999'; b.onclick = () => window.__mediaHandlers.enterpictureinpicture?.(); document.body.append(b); });
  await p.click('#leave-tab'); await p.waitForFunction(() => !!documentPictureInPicture.window, null, { timeout: 5000 }).catch(() => {});
  const shown = await p.evaluate(() => { const d = documentPictureInPicture.window?.document, cv = d?.querySelector('canvas.profile'); return { text: d?.body.innerText.replace(/\s+/g, ' ') ?? '', profile: cv ? [cv.clientWidth, cv.clientHeight] : null }; });
  check('mini view: leaving the ride\'s tab opens it, the numbers over the road profile', /POWER .*SPEED .*GRADE/.test(shown.text) && shown.profile?.[0] > 100 && shown.profile?.[1] > 40, JSON.stringify(shown));
  // W pressed in the mini view reaches the ride.
  await p.evaluate(() => documentPictureInPicture.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' })));
  await p.waitForTimeout(1500);
  const power = await p.evaluate(() => Number(documentPictureInPicture.window.document.querySelector('.power .v')?.textContent ?? 0));
  await p.evaluate(() => documentPictureInPicture.window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW' })));
  check('mini view: W pressed in it pedals the ride', power > 100, `${power} W`);
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(400);
  check('mini view: back on the ride\'s tab, it closes', !(await isOpen()));
  // By hand before leaving: M on the ride, or Menu → Display; back on the ride, it closes again.
  await p.keyboard.press('KeyM'); await p.waitForTimeout(600);
  const byKey = await isOpen();
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(400);
  const closedAgain = !(await isOpen());
  await p.keyboard.press('Escape'); await p.waitForSelector('.ride-menu');
  await p.getByRole('tab', { name: 'Display' }).click();
  await p.getByRole('button', { name: 'Open it now' }).click(); await p.waitForTimeout(600);
  check('mini view: opened by hand (M, or Display) before leaving; back on the ride it closes', byKey && closedAgain && await isOpen(), `M ${byKey}, closed ${closedAgain}`);
  // Display · Mini view off: closed, and switching tabs no longer opens it.
  await p.getByLabel(/^Mini view/).uncheck(); await p.waitForTimeout(300);
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('op:hud') || '{}').mini), handler = await p.evaluate(() => !!window.__mediaHandlers.enterpictureinpicture);
  check('mini view: turned off in Display, it closes and switching tabs leaves it closed', saved === false && !(await isOpen()) && !handler, `saved ${saved}, handler ${handler}`);
  await c.close();
});

// 20. Draw on a map (Custom route): search a place, click points, the road between them from the
// server's planner; move, take out, undo, back to the start; then the importer's preview and a ride.
// The map's style, the router and the search are stood in for: no call leaves for the public ones.
await section('draw on a map', async () => {
  const c = await context({ simple: true }), p = await c.newPage();
  const outside = [];
  p.on('request', r => { if (/brouter|photon|komoot/.test(r.url())) outside.push(r.url()); });
  await p.route('https://tiles.openfreemap.org/styles/**', r => r.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'ground', type: 'background', paint: { 'background-color': '#10141a' } }] } }));
  // The planner: a road bowing off the straight line with a point every 100 m or so (as BRouter's
  // are), climbing 2 m a point, 30 % of it gravel.
  // The first ask for each leg finds the planner busy (429): the drawer asks again by itself.
  const legs = [], busyOnce = new Set();
  await p.route(/\/api\/routes\/plan\?/, r => {
    const q = new URL(r.request().url()).searchParams, [a, b] = ['from', 'to'].map(k => q.get(k).split(',').map(Number));
    if (!busyOnce.has(q.toString())) { busyOnce.add(q.toString()); return r.fulfill({ status: 429, json: { ok: false, error: 'Slow down a little.' } }); }
    legs.push(q.get('profile'));
    const n = Math.max(6, Math.ceil(Math.hypot((b[0] - a[0]) * 78800, (b[1] - a[1]) * 111320) / 100));
    const coords = Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [a[0] + (b[0] - a[0]) * t + Math.sin(t * Math.PI) * .002, a[1] + (b[1] - a[1]) * t, 80 + i * .2]; });
    const length = coords.slice(1).reduce((d, c, i) => d + Math.hypot((c[0] - coords[i][0]) * 78800, (c[1] - coords[i][1]) * 111320), 0);
    return r.fulfill({ json: { ok: true, leg: { coords, length, unpaved: length * .3 } } });
  });
  await p.route(/\/api\/places\?/, r => r.fulfill({ json: { ok: true, places: [{ name: 'Novi Sad', detail: 'Vojvodina, Serbia', lon: 19.845, lat: 45.255, bbox: [19.80, 45.23, 19.89, 45.28] }] } }));
  await p.goto(`${base}/`); await p.waitForSelector('.op-launch');
  await p.click('.custom-route-entry');
  const first = await p.waitForSelector('.route-workshop [role=tab][aria-selected=true]').then(el => el.textContent());
  await p.waitForSelector('.route-draw-canvas canvas'); await p.waitForSelector('.route-draw-wait', { state: 'detached', timeout: 15000 });
  await p.fill('.route-draw-search input', 'Novi Sad');
  await p.click('.route-draw-search li button', { timeout: 5000 }); await p.waitForTimeout(1200);
  const box = await p.$eval('.route-draw-canvas', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const mapTop = () => p.$eval('.route-draw-map', el => Math.round(el.getBoundingClientRect().top)), emptyTop = await mapTop();
  const at = (fx, fy) => ({ x: box.x + box.w * fx, y: box.y + box.h * fy });
  for (const [fx, fy] of [[.3, .6], [.55, .35], [.75, .62]]) { const pt = at(fx, fy); await p.mouse.click(pt.x, pt.y); await p.waitForTimeout(250); }
  const pins = () => p.$$eval('.route-draw-pin', els => els.map(e => e.dataset.kind));
  const ready = () => p.waitForFunction(() => !document.querySelector('.setup-dialog-footer .setup-primary')?.disabled, null, { timeout: 8000 }).then(() => true, () => false);
  const three = await pins(), drawn = await ready(), drawnTop = await mapTop();
  check('draw: the map opens first; three clicks are three points, the road between them found (asked again when the planner was busy)', first === 'Draw on a map' && JSON.stringify(three) === '["start","via","end"]' && drawn && legs.length === 2 && legs.every(l => l === 'road'), `${first} · ${three} · legs ${legs.join(',')} · ready ${drawn}`);
  check('draw: the map stays put as the route takes shape (the profile and the status line keep their room)', emptyTop === drawnTop, `map top ${emptyTop} → ${drawnTop}`);
  // Take the middle point out, then undo it.
  await p.click('.route-draw-pin[data-kind=via]'); await p.waitForTimeout(300);
  const without = (await pins()).length;
  await p.getByRole('button', { name: 'Undo' }).click(); await p.waitForTimeout(300);
  const back = (await pins()).length;
  // Gravel asks the planner again; back to the start closes the loop.
  await p.getByRole('radio', { name: 'Gravel' }).click(); await ready();
  await p.getByRole('button', { name: 'Back to start' }).click(); await ready();
  const stats = await p.$$eval('.route-draw .route-stats dd', els => els.map(e => e.textContent));
  check('draw: a point taken out and put back; gravel and back to the start: a loop, its numbers and 30 % off tarmac', without === 2 && back === 3 && legs.filter(l => l === 'gravel').length === 3 && parseFloat(stats[0]) > 1 && stats[3] === '30%', `${without} → ${back} points · ${stats.join(' · ')}`);
  await p.screenshot({ path: `${out}draw-map.png` });
  // Next: the importer's preview, as a file would be; back to the map, the drawing is still there; ridden in stylised scenery.
  await p.click('.setup-dialog-footer .setup-primary');
  const label = await p.waitForSelector('.route-preview-file span', { timeout: 5000 }).then(el => el.textContent(), () => '');
  const tab = await p.$eval('.route-workshop [role=tab][aria-selected=true]', el => el.textContent);
  await p.getByRole('tab', { name: 'Draw on a map' }).click(); await p.waitForTimeout(300);
  const keptPins = (await pins()).length;
  await p.getByRole('tab', { name: 'Import GPX / FIT' }).click(); await p.waitForSelector('.route-preview-file span', { timeout: 5000 });
  check('draw: back on the map after the preview, the drawing is still there', keptPins === 3, `${keptPins} points`);
  await p.check('input[name=route-world][value=stylized]');
  await p.click('.setup-dialog-footer .setup-primary');
  const rode = await p.waitForURL(/\/play\?map=route_[a-f0-9]{32}/, { timeout: 20000 }).then(() => true, () => false);
  await p.waitForSelector('.simple-map canvas', { timeout: 30000 }).catch(() => {});
  const kept = await p.evaluate(() => JSON.parse(localStorage.getItem('op:savedRoutes') ?? '[]')[0] ?? null);
  check('draw: on to the preview as a file would be, then a ride on it, kept with your routes as a loop', /^DRAWN ON THE MAP · \d+\.\d KM$/.test(label) && tab === 'Import GPX / FIT' && rode && kept?.title === 'Novi Sad ride' && /circuit/.test(kept?.description ?? '') && outside.length === 0, `${label} · ${tab} · ${p.url()} · kept ${kept?.title}, ${kept?.description} · outside calls ${outside.length}`);
  await c.close();
});

check('no page errors in the rides', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
await browser.close();
await end();
