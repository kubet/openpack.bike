// Shared by the browser suites (bin/e2e-*.mjs, bin/check-setup.mjs): Playwright's Chromium, the
// server under test, and checks with their report (.test-artifacts/results/<suite>.json), which
// bin/e2e.mjs adds up. Sections run on their own: one that throws or times out is a failed check,
// and the next still runs; E2E_ONLY picks sections by name (comma-separated, any part of the name).
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The server under test. */
export const base = (process.env.OPENPACK_URL ?? 'http://localhost:3000').replace(/\/$/, '');
export const artifacts = (dir) => fileURLToPath(new URL(`../.test-artifacts/${dir}/`, import.meta.url));

/** Chromium to launch: PLAYWRIGHT_MODULE's when given, else playwright-core (a dev dependency) with
 *  the newest Chrome for Testing that Playwright installed (or PLAYWRIGHT_CHROMIUM). */
export async function chromium() {
  if (process.env.PLAYWRIGHT_MODULE) return (await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)).chromium;
  const { chromium: pw } = await import('playwright-core');
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM ?? installedChrome();
  return { launch: (options = {}) => pw.launch({ ...options, executablePath }) };
}
function installedChrome() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), platform() === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  const builds = existsSync(cache) ? readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))) : [];
  const inside = platform() === 'darwin'
    ? ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']
    : ['chrome-linux/chrome', 'chrome-linux64/chrome'];
  for (const build of builds) for (const path of inside) if (existsSync(join(cache, build, path))) return join(cache, build, path);
  throw new Error(`No Chromium in ${cache}. Install one with: bunx playwright-core install chromium (or set PLAYWRIGHT_CHROMIUM).`);
}

/** The launch flags every suite uses: real WebGL on the GPU. */
export const GPU_ARGS = [...(platform() === 'darwin' ? ['--use-angle=metal'] : []), '--enable-webgl', '--ignore-gpu-blocklist'];

/** Is section `name` picked by E2E_ONLY? */
export function selected(name) {
  const only = process.env.E2E_ONLY?.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return !only?.length || only.some(s => name.toLowerCase().includes(s));
}

/** A suite's checks: `check` records one, `skip` one that could not run here (reported apart: not a
 *  pass), `section` runs a named part (skipped when not picked; a throw is recorded as its
 *  failure), `end` writes the report and sets the exit code. */
export function suite(name) {
  const results = [], started = Date.now();
  const check = (label, ok, detail = '') => {
    results.push({ name: label, ok: !!ok, ...(detail ? { detail: String(detail).slice(0, 600) } : {}) });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${String(detail).slice(0, 300)})` : ''}`);
  };
  const skip = (label, why) => {
    results.push({ name: label, ok: true, skipped: true, detail: why });
    console.log(`SKIP  ${label}  (${why})`);
  };
  const section = async (label, run) => {
    if (!selected(label)) return;
    const t = Date.now();
    try { await run(); }
    catch (error) { check(`${label}: ran to the end`, false, String(error?.message ?? error).split('\n')[0]); }
    console.log(`      · ${label} ${((Date.now() - t) / 1000).toFixed(1)} s`);
  };
  const end = async (extra = {}) => {
    const failed = results.filter(r => !r.ok), skipped = results.filter(r => r.skipped), passed = results.length - failed.length - skipped.length, dir = artifacts('results');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${name}.json`), JSON.stringify({ suite: name, base, ms: Date.now() - started, passed, failed: failed.length, skipped: skipped.length, results, ...extra }, null, 2));
    console.log(`\n${passed}/${passed + failed.length} passed${skipped.length ? `, ${skipped.length} skipped` : ''} (${name}, ${((Date.now() - started) / 1000).toFixed(0)} s)`);
    if (failed.length) process.exitCode = 1;
  };
  return { check, skip, section, end, results };
}
