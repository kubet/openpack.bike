import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { crawlerHtml, isCrawler } from "./crawlerHome";

test("Google's agents and crawlers get the plain page; browsers, Chrome included, the game", () => {
  for (const ua of ["Google", "GoogleAgent-URLContext", "Mozilla/5.0 (compatible; Google-Agent)", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0)", "facebookexternalhit/1.1", "Twitterbot/1.0"])
    expect(isCrawler(ua)).toBe(true);
  for (const ua of ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1", "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36", "", null])
    expect(isCrawler(ua)).toBe(false);
});

test("the plain page is index.html's readable part: no game script, splash or model fetch", () => {
  const index = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8"), plain = crawlerHtml(index);
  expect(index).toContain('src="/dist/main.js"');
  expect(index).not.toContain("static-shot\" src");
  expect(plain).not.toContain("/dist/main.js");
  expect(plain).not.toContain("boot-splash\" id");
  expect(plain).not.toContain("cyclist-animation-suite.glb");
  expect(plain).not.toContain("navigator.userAgentData");
  for (const kept of ["<title>OpenPack", 'name="description"', "application/ld+json", '<h1>OpenPack</h1>', "https://openpack.bike/privacy", "https://openpack.bike/terms", "Sign in with Google", 'class="static-shot"'])
    expect(plain).toContain(kept);
});
