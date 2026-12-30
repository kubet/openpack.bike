// Every end-to-end suite, one after another (one browser at a time), against a running game server
// and Go API, then one summary. Exit code 1 when any check failed.
//
//   bun run e2e                                   all suites, http://localhost:3000
//   bun run e2e --url=http://localhost:3040       another server
//   bun run e2e --only=features --sections=group,speech
//
// First it checks that the servers answer and asks for the client bundle (the dev server rebuilds
// it before answering when a source changed, so a stale bundle can't pass a change it lacks).
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || 'true']; }));
const base = (args.url ?? process.env.OPENPACK_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const SUITES = [
  { name: 'setup', about: 'devices, controllers, the setup screens', cmd: ['node', 'bin/check-setup.mjs'] },
  { name: 'free-ride', about: 'the home page, riding, the menu, imports, phones', cmd: ['node', 'bin/e2e-free-ride.mjs'] },
  { name: 'features', about: 'races, workouts, rooms, accounts, trainers, photos', cmd: ['node', 'bin/e2e-features.mjs'] },
  { name: 'mobile', about: "iPhone and iPad in Safari's engine: touch riding, layout, no WebGL", cmd: ['node', 'bin/e2e-mobile.mjs'] },
  { name: 'app', about: 'the iPhone app\'s bridge, simulated: Bluetooth, sign-in, share sheet', cmd: ['node', 'bin/e2e-app.mjs'] },
  { name: 'api', about: 'accounts, rides and friends through the API', cmd: ['bun', 'bin/api-smoke.ts', base], report: false },
];
const only = args.only?.split(',').map(s => s.trim());
const picked = SUITES.filter(s => !only || only.includes(s.name));
if (!picked.length) { console.error(`No suite called ${args.only}: ${SUITES.map(s => s.name).join(', ')}.`); process.exit(2); }

// The servers, and a current bundle.
const answer = async path => { try { const r = await fetch(base + path, { signal: AbortSignal.timeout(60_000) }); return r.status; } catch { return 0; } };
const game = await answer('/api/status'), api = await answer('/api/v1/session'), bundle = await answer('/dist/main.js');
if (game !== 200 || bundle !== 200) { console.error(`The game server at ${base} isn't answering (status ${game}, bundle ${bundle}). Start it: bun run dev`); process.exit(2); }
if (api !== 200) { console.error(`The Go API behind ${base} isn't answering (${api}): rooms, accounts and the phone link need it. Start it: cd backend && OPENPACK_DEV=1 go run ./cmd/openpack-api`); process.exit(2); }

const results = [];
for (const suite of picked) {
  console.log(`\n━━ ${suite.name} · ${suite.about}`);
  const started = Date.now();
  const code = await new Promise(resolve => spawn(suite.cmd[0], suite.cmd.slice(1), { stdio: 'inherit', env: { ...process.env, OPENPACK_URL: base, ...(args.sections ? { E2E_ONLY: args.sections } : {}) } }).on('exit', c => resolve(c ?? 1)));
  let passed = null, failed = null, skipped = 0, failures = [];
  if (suite.report !== false) {
    try {
      const r = JSON.parse(await readFile(new URL(`../.test-artifacts/results/${suite.name}.json`, import.meta.url), 'utf8'));
      if (r.ms <= Date.now() - started + 1000) { passed = r.passed; failed = r.failed; skipped = r.skipped ?? 0; failures = r.results.filter(x => !x.ok).map(x => x.name); }
    } catch { /* no report: the suite didn't get that far */ }
  }
  results.push({ name: suite.name, code, passed, failed, skipped, failures, seconds: Math.round((Date.now() - started) / 1000) });
}

console.log('\n━━ summary');
for (const r of results) console.log(`${r.code === 0 ? 'PASS' : 'FAIL'}  ${r.name.padEnd(10)} ${r.passed === null ? (r.code === 0 ? 'ok' : `exit ${r.code}`) : `${r.passed}/${r.passed + r.failed}${r.skipped ? ` (${r.skipped} skipped)` : ''}`}  ${r.seconds} s${r.failures.length ? `  · ${r.failures.slice(0, 3).join(' · ')}` : ''}`);
const bad = results.filter(r => r.code !== 0);
console.log(bad.length ? `\n${bad.length} of ${results.length} suites failed.` : `\nAll ${results.length} suites passed.`);
process.exit(bad.length ? 1 : 0);
