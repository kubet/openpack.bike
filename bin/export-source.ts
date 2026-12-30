#!/usr/bin/env bun
// Start from an empty directory, not a Git archive: local development may include
// uncommitted source, old reference material, rider recordings and operator files.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { CATALOG_ROUTES } from "../src/shared/catalogRoutes";

const root = realpathSync(join(import.meta.dir, ".."));
const files = new Set([
  ".gitignore", ".github/workflows/ci.yml", "package.json", "bun.lock", "tsconfig.json", "server.ts",
  "LICENSE", "README.md", "THIRD_PARTY.md", "CONTRIBUTING.md", "SECURITY.md",
  "CONTROLLERS.md", "REAL_TERRAIN.md", "RESISTANCE_MODEL.md", "TRAINER_SETUP.md",
  "src/server/fixtures/novi-sad-kosovska.json",
  "backend/.gitignore", "backend/.env.example", "backend/go.mod", "backend/go.sum",
  "backend/README.md", "backend/ARCHITECTURE.md", "backend/SCALING.md", "backend/internal/api/catalog.json",
  "backend/internal/game/testdata/honesty.json.gz", "backend/internal/game/testdata/room-trace.json.gz",
  // The rider and bike (cyclist/) are OpenPack's own and stay out of the public source: only the stand-in goes.
  "cyclist/stand-in/README.md", "cyclist/stand-in/cyclist-animation-suite.glb",
  "public/lowpoly/roadside.glb", "public/lowpoly/textures/PandaMat_baseColor.png", "public/lowpoly/license.txt",
  "public/manifest.webmanifest", "public/robots.txt", "public/sitemap.xml", "public/og-image.jpg", "docs/ride.jpg", "public/textures/manifest.json",
  "maps/oval.png", ...CATALOG_ROUTES.map(r => `maps/${r.id}.json`),
]);
for (const pattern of [
  "src/**/*.{ts,tsx}", "backend/cmd/**/*.go", "backend/internal/**/*.{go,sql}",
  "bin/{api-smoke,blueprints,export-source,fetch-textures,genmap,ph,room-trace,stand-in-rider,verify-real-terrain}.ts",
  "bin/{check-setup,e2e,e2e-app,e2e-features,e2e-free-ride,e2e-lib,e2e-mobile}.mjs",
  "bin/gltf-subset.py",
  "maps/{oval,big_loop,figure8,mountain_pass,alpine_loop,desert_oval,fjord_coast,sunset_descent,volcanic_caldera}.json",
  "maps/proc_{alpine,alpine_8,desert,fjord,sunset,volcanic}.json",
  "public/{styles,legal}.css", "public/{index,privacy,remote,terms,terrain-attribution,trainer-setup}.html",
  "public/{logo,icon,icon-maskable}.svg", "public/{apple-touch-icon,icon-192,icon-512,icon-maskable-512}.png",
  "public/licenses/*.txt", "public/textures/{dirt,grass,rock,snow}/{diff,nor,rough}.jpg",
  "cyclist/stand-in/appearance/{Bike_Livery,Body_Gear,Body_Kit,Glasses,Helmet}.png",
  "companion/*/README.md", "companion/*/*.xcodeproj/project.pbxproj", "companion/*/*.xcodeproj/xcshareddata/xcschemes/*.xcscheme",
  "companion/*/{Shared,Tests,Watch,App}/*.{h,m,swift,ts,sh,entitlements,plist}", "companion/watch-hr/check.sh", "companion/ios/App/Icons/*.png",
]) {
  const before = files.size;
  for (const path of new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })) files.add(path);
  if (files.size === before) throw new Error(`No source files matched ${pattern}`);
}

const output = join(root, ".release");
mkdirSync(output, { recursive: true });
const dest = mkdtempSync(join(output, "openpack-"));
for (const path of files) {
  const src = resolve(root, path);
  if (!src.startsWith(root + sep) || realpathSync(src) !== src || !statSync(src).isFile()) {
    throw new Error(`Not a regular source file: ${path}`);
  }
  const target = join(dest, path);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(src, target);
}
console.log(`Copied ${files.size} files without Git history. Review licences and scan before publishing:\n${dest}`);
