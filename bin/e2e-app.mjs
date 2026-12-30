/**
 * The OpenPack app for iPhone (companion/ios) from the page's side, in Safari's engine (Playwright
 * WebKit, iPhone profile) with the app simulated: its bridge answers as Bridge.swift does, with a
 * trainer, a heart strap and a pair of earbuds in range. The real app on a phone is checked by
 * companion/ios/README.md's device steps; this checks that the game uses the bridge as it should.
 *
 *   1. Pairing: the game sees Bluetooth (no Bluefy notice), the app's chooser lists only what the
 *      role's filters accept, cancelling is quiet, choosing connects, and the trainer's data and
 *      ERG commands flow through the bridge.
 *   2. A dropped trainer is reconnected by the game; after a reload the saved setup reconnects
 *      without the chooser (getDevices).
 *   3. Riding on the trainer: no on-screen pedal, the screen kept on through the app, the .FIT goes
 *      to the share sheet; signed in (development servers), the ride is analysed on the account.
 *   4. Google sign-in goes through the app's sheet; a code the server refuses shows why.
 *
 *   node bin/e2e-app.mjs                 (needs WebKit: node node_modules/playwright-core/cli.js install webkit)
 */
import { base, suite } from './e2e-lib.mjs';

const { check, skip, section, end } = suite('app');
const { webkit, devices } = await import('playwright-core');
let browser;
try { browser = await webkit.launch(); }
catch (error) {
  skip('app: WebKit', `not installed (${String(error.message).split('\n')[0].slice(0, 80)}): node node_modules/playwright-core/cli.js install webkit`);
  await end(); process.exit(process.exitCode ?? 0);
}

// The app, simulated in the page: Bridge.swift's messages and events (src/client/native/bridge.ts).
const fakeApp = () => {
  localStorage.setItem('op:onboarded', '1');
  const b64 = bytes => btoa(String.fromCharCode(...bytes)), U = n => n.toString(16).padStart(8, '0') + '-0000-1000-8000-00805f9b34fb';
  const FTMS = U(0x1826), BIKE = U(0x2ad2), FEATURE = U(0x2acc), CONTROL = U(0x2ad9), RANGE = U(0x2ad8), HR = U(0x180d), HRM = U(0x2a37);
  const app = { calls: [], writes: [], saved: [], awake: false, scanning: false, power: 240, google: null, connected: new Set(), notifying: new Set() };
  const peripherals = {
    'trainer-uuid': { name: 'KICKR CORE 5E1D', rssi: -58, services: { [FTMS]: { [BIKE]: ['notify'], [FEATURE]: ['read'], [RANGE]: ['read'], [CONTROL]: ['write', 'indicate'] } } },
    'strap-uuid': { name: 'HRM-Pro 41', rssi: -77, services: { [HR]: { [HRM]: ['notify'] } } },
    'earbuds-uuid': { name: 'Earbuds', rssi: -48, services: {} },
  };
  const emit = e => setTimeout(() => window.__openpackNative?.(e), 0), ok = value => ({ ok: true, value }), fail = (name, message) => ({ ok: false, error: { name, message } });
  setInterval(() => {
    if (app.scanning) for (const [id, p] of Object.entries(peripherals)) emit({ type: 'advert', id, name: p.name, rssi: p.rssi, services: Object.keys(p.services), manufacturer: [] });
    if (app.connected.has('trainer-uuid') && app.notifying.has(`trainer-uuid|${FTMS}|${BIKE}`)) {
      const b = new Uint8Array(8), v = new DataView(b.buffer);
      v.setUint16(0, 0x44, true); v.setUint16(2, 3000, true); v.setUint16(4, 180, true); v.setInt16(6, app.power, true);
      emit({ type: 'value', id: 'trainer-uuid', service: FTMS, characteristic: BIKE, value: b64(b) });
    }
    if (app.connected.has('strap-uuid') && app.notifying.has(`strap-uuid|${HR}|${HRM}`)) emit({ type: 'value', id: 'strap-uuid', service: HR, characteristic: HRM, value: b64([0, 147]) });
  }, 250);
  const handler = { postMessage: async m => {
    app.calls.push(m.op === 'save' ? { op: 'save', name: m.name } : m);
    const p = peripherals[m.id];
    switch (m.op) {
      case 'scan': app.scanning = !!m.on; return ok();
      case 'available': return ok(true);
      case 'connect': if (!p) return fail('NetworkError', 'Unknown device.'); app.connected.add(m.id); return ok();
      case 'disconnect': app.connected.delete(m.id); return ok();
      case 'services': return ok(Object.keys(p.services).filter(s => !m.service || s === m.service));
      case 'characteristics': return ok(Object.entries(p.services[m.service] ?? {}).filter(([u]) => !m.characteristic || u === m.characteristic).map(([uuid, properties]) => ({ uuid, properties })));
      case 'read': {
        const b = new Uint8Array(8), v = new DataView(b.buffer);
        if (m.characteristic === FEATURE) { v.setUint32(0, (1 << 14) | 2, true); v.setUint32(4, (1 << 13) | 8, true); return ok(b64(b)); }
        if (m.characteristic === RANGE) { v.setInt16(0, 0, true); v.setInt16(2, 2000, true); v.setUint16(4, 1, true); return ok(b64(b.subarray(0, 6))); }
        return fail('NotSupportedError', 'GATT operation not permitted.');
      }
      case 'write': {
        const bytes = [...atob(m.value)].map(c => c.charCodeAt(0));
        app.writes.push({ id: m.id, characteristic: m.characteristic, bytes });
        if (m.characteristic === CONTROL && app.notifying.has(`${m.id}|${m.service}|${CONTROL}`)) emit({ type: 'value', id: m.id, service: m.service, characteristic: CONTROL, value: b64([0x80, bytes[0], 1]) });
        return ok();
      }
      case 'notify': { const k = `${m.id}|${m.service}|${m.characteristic}`; if (m.on) app.notifying.add(k); else app.notifying.delete(k); return ok(); }
      case 'awake': app.awake = !!m.on; return ok();
      case 'save': app.saved.push({ name: m.name, type: m.type, bytes: atob(m.data).length }); return ok();
      case 'googleSignIn': return ok(app.google);
      default: return fail('NotSupportedError', `No such app request: ${m.op}`);
    }
  } };
  window.webkit = { messageHandlers: { openpack: handler } };
  window.__app = app;
};

const iphone = devices['iPhone 15 Pro'];
const ctx = await browser.newContext({ ...iphone });
await ctx.addInitScript(fakeApp);
const page = await ctx.newPage(), errors = [], uploads = [];
page.on('response', async r => { if (r.url().endsWith('/api/v1/me/rides') && r.request().method() === 'POST') uploads.push(`${r.status()} ${JSON.stringify((await r.json().catch(() => ({}))).analysis ?? null)}`); });
page.on('pageerror', e => errors.push(String(e).slice(0, 160)));
page.setDefaultTimeout(20000);
const app = () => page.evaluate(() => ({ ...window.__app, connected: [...window.__app.connected], notifying: [...window.__app.notifying], calls: window.__app.calls.map(c => c.op) }));
const chooser = page.getByRole('dialog', { name: 'Choose a Bluetooth device' });
const pair = name => page.getByRole('button', { name: new RegExp(`Pair ${name}$`) }).click();

try {
  await section('pairing through the app', async () => {
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.op-rail-row', { timeout: 30000 });
    check('app: the page knows it is in the app', await page.evaluate(() => document.documentElement.classList.contains('native-app') && typeof navigator.bluetooth?.requestDevice === 'function'));
    await page.locator('[data-device-role=control]').click();
    await page.getByRole('dialog', { name: 'Ride setup' }).waitFor();
    check('app: no Bluefy notice in the setup', await page.locator('.bluetooth-unavailable').count() === 0);
    await pair('trainer control');
    await chooser.waitFor();
    await page.waitForSelector('.native-chooser-list button');
    await page.waitForTimeout(800);
    const listed = await chooser.locator('.native-chooser-list button').allInnerTexts();
    check('app: the chooser lists only what the trainer filters accept', listed.length === 1 && /KICKR CORE/.test(listed[0]), JSON.stringify(listed));
    await chooser.getByRole('button', { name: 'Cancel', exact: true }).click();
    await chooser.waitFor({ state: 'detached' });
    const quiet = await page.locator('.setup-error').count() === 0 && !(await app()).scanning;
    check('app: cancelling closes it quietly and stops the scan', quiet);
    await pair('trainer control');
    await chooser.locator('.native-chooser-list button', { hasText: 'KICKR CORE' }).click();
    await page.locator('[data-device-id="trainer-uuid"]').waitFor();
    const a = await app();
    check('app: choosing connects and subscribes through the bridge', a.connected.includes('trainer-uuid') && a.notifying.some(k => k.includes('00002ad2')) && !a.scanning, JSON.stringify(a.notifying));
    await page.getByLabel('Resistance mode', { exact: true }).selectOption('erg');
    await page.waitForFunction(() => window.__app.writes.some(w => w.characteristic.startsWith('00002ad9') && w.bytes[0] === 5));
    await page.getByText('Command acknowledged by trainer', { exact: false }).waitFor();
    check('app: ERG targets reach the trainer and its answers come back', true);
    await page.getByRole('button', { name: 'Heart', exact: true }).click();
    await pair('heart rate');
    await chooser.locator('.native-chooser-list button', { hasText: 'HRM-Pro' }).click();
    await page.locator('[data-device-id="strap-uuid"]').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-device-id="strap-uuid"]')?.textContent?.includes('147'), null, { timeout: 8000 }).catch(() => {});
    check('app: the heart strap pairs and its beats arrive', (await page.locator('[data-device-id="strap-uuid"]').innerText()).includes('147'));
  });

  await section('drops and saved setup', async () => {
    const before = (await page.evaluate(() => window.__app.calls.filter(c => c.op === 'connect' && c.id === 'trainer-uuid').length));
    await page.evaluate(() => { window.__app.connected.delete('trainer-uuid'); window.__openpackNative({ type: 'disconnected', id: 'trainer-uuid' }); });
    await page.waitForFunction(n => window.__app.calls.filter(c => c.op === 'connect' && c.id === 'trainer-uuid').length > n && window.__app.connected.has('trainer-uuid'), before, { timeout: 15000 }).catch(() => {});
    check('app: a dropped trainer is reconnected by the game', (await app()).connected.includes('trainer-uuid'));
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.op-rail-row', { timeout: 30000 });
    await page.waitForFunction(() => window.__app.connected.has('trainer-uuid') && window.__app.connected.has('strap-uuid'), null, { timeout: 15000 }).catch(() => {});
    const a = await app();
    check('app: after a reload the saved setup reconnects without the chooser', a.connected.length === 2 && !a.calls.includes('scan'), JSON.stringify(a.calls));
  });

  await section('Google sign-in through the app', async () => {
    await page.goto(`${base}/profile/account`, { waitUntil: 'domcontentloaded' });
    const google = page.locator('.account-google').first();
    await google.waitFor({ timeout: 20000 });
    await page.evaluate(() => { window.__app.google = { code: 'a1.nobody.1.c2ln', verifier: 'v' }; });
    await google.click();
    const refused = await page.getByText('That Google sign-in expired. Try again.').waitFor({ timeout: 8000 }).then(() => true, () => false);
    const a = await app();
    check('app: sign-in goes through the app, a refused code says why', a.calls.includes('googleSignIn') && refused);
  });

  // Signed in (development servers hand out sign-in codes), the ride goes to the account and is analysed.
  const email = `app.${Date.now()}@example.com`;
  const signedIn = await page.evaluate(async email => {
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const start = await post('/api/v1/auth/email/start', { email }).then(r => r.ok ? r.json() : null).catch(() => null);
    return !!start?.devCode && (await post('/api/v1/auth/email/verify', { email, code: start.devCode, name: 'App QA' })).ok;
  }, email);

  await section('riding on the trainer', async () => {
    await page.goto(`${base}/play?map=desert_oval&mode=free`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!document.querySelector('.hud-ride-stats') && !document.querySelector('.op-loading:not(.op-loading-out)'), null, { timeout: 120000 });
    await page.waitForTimeout(6000);
    const speed = await page.$eval('.ride-stat-main .value', el => Number(el.textContent));
    const a = await app();
    check('app: the trainer rides (240 W from the bridge), no on-screen pedal', speed > 5 && await page.locator('.touch-pedal').count() === 0, `${speed} km/h`);
    check('app: the screen is kept on through the app while riding', a.awake === true);
    await page.locator('.hud-menu-button').click();
    await page.getByRole('dialog', { name: 'Ride menu' }).waitFor();
    await page.getByRole('button', { name: /Download \.FIT/ }).click();
    await page.waitForFunction(() => window.__app.saved.length > 0, null, { timeout: 8000 }).catch(() => {});
    const saved = (await app()).saved[0];
    check('app: the .FIT goes to the share sheet', !!saved && /\.fit$/.test(saved.name) && saved.type === 'application/vnd.ant.fit' && saved.bytes > 100, JSON.stringify(saved));
    if (!signedIn) { skip('app: the ride is analysed on the account', 'no sign-in codes on this server'); return; }
    // Ride on, then leave by the menu: the ride goes to the account with its seconds.
    await page.getByRole('dialog', { name: 'Ride menu' }).getByRole('tab', { name: 'Ride', exact: true }).click().catch(() => {});
    await page.locator('.ride-menu-resume').click();
    await page.waitForTimeout(40000);
    await page.locator('.hud-menu-button').click();
    await page.locator('.ride-menu-exit:not(.menu-end)').click();
    await page.waitForURL(u => new URL(u).pathname === '/', { timeout: 15000 });
    const analysis = await page.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        const rides = await fetch('/api/v1/me/rides').then(r => r.json());
        const ride = rides.rides?.[0];
        if (ride) { const r = await fetch(`/api/v1/me/rides/${ride.id}/analysis`); if (r.ok) return r.json(); }
        await new Promise(r => setTimeout(r, 500));
      }
      return null;
    });
    const p = analysis?.summary?.power, e = analysis?.energy;
    check('app: the ride is analysed on the account: measured 240 W, the energy accounted for', !!analysis && p.source === 'measured' && Math.abs(p.avg - 240) < 15 && e.pedal > 5 && Math.abs(e.residualPct) < 5 && analysis.series.d.length > 5,
      JSON.stringify({ uploads, power: p, residualPct: e?.residualPct, aero: e?.aero, rolling: e?.rolling, gravity: e && e.gravityUp - e.gravityDown, samples: analysis?.quality?.samples }));
  });


  if (signedIn) await page.evaluate(email => fetch('/api/v1/me', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmEmail: email }) }), email);
  check('app: no page errors', !errors.length, errors.join(' | '));
} finally {
  await browser.close();
}
await end();
