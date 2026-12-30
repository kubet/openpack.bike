import { expect, test } from "bun:test";
import { browserOf, codePath, platformOf } from "./errorReport";

test("error reports keep code paths, not URLs with queries", () => {
  expect(codePath("at f (https://openpack.bike/dist/main.js?rev=ride7:12:34)")).toBe("at f (/dist/main.js:12:34)");
  expect(codePath("http://localhost:3000/dist/terrainWorker.js:1:9")).toBe("/dist/terrainWorker.js:1:9");
});

test("error reports name the platform and browser kind", () => {
  expect(platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1")).toBe("ios");
  expect(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 5)).toBe("ios");
  expect(platformOf("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36")).toBe("android");
  expect(browserOf("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1")).toBe("safari");
  expect(browserOf("Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/141.0 Mobile/15E148 Safari/604.1")).toBe("chrome");
  expect(browserOf("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/141.0 Safari/537.36 Edg/141.0")).toBe("edge");
  expect(browserOf("Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 OpenPackApp/1.0")).toBe("openpack-app");
});
