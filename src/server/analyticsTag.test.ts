import { expect, test } from "bun:test";
import { umamiWebsite, withAnalytics } from "./analyticsTag";

test("only a well-formed website id turns counting on", () => {
  expect(umamiWebsite(undefined)).toBeNull();
  expect(umamiWebsite("")).toBeNull();
  expect(umamiWebsite('x" onload="alert(1)')).toBeNull();
  expect(umamiWebsite(" 0D8F2A1B-1234-4ABC-9DEF-0123456789AB ")).toBe("0d8f2a1b-1234-4abc-9def-0123456789ab");
});

test("the tag loads from our own address, on openpack.bike only, honouring Do Not Track", () => {
  const html = withAnalytics("<html><head><title>x</title></head><body></body></html>", "0d8f2a1b-1234-4abc-9def-0123456789ab");
  expect(html).toContain('<script defer src="/telemetry.js" data-website-id="0d8f2a1b-1234-4abc-9def-0123456789ab" data-domains="openpack.bike" data-do-not-track="true"></script>\n</head>');
  expect(withAnalytics("<p>no head</p>", "0d8f2a1b-1234-4abc-9def-0123456789ab")).toBe("<p>no head</p>");
});
