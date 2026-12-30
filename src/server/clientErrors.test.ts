import { expect, test } from "bun:test";
import { clientErrorLine, parseClientError } from "./clientErrors";

test("a client error report is checked, cut to size and carries nothing about the rider", () => {
  expect(parseClientError(null)).toBeNull();
  expect(parseClientError({ message: "" })).toBeNull();
  expect(parseClientError([1])).toBeNull();
  const e = parseClientError({ message: "x".repeat(900) + "\n\u0007", source: "/dist/main.js:1:2", stack: "at a\nat b", page: "/play?map=secret#x", platform: "ios", browser: "safari", gpu: "Apple GPU", webgl: true, email: "a@b.co", user: "u1" })!;
  expect(e.message.length).toBe(300);
  expect(e.page).toBe("/play");
  expect(e.platform).toBe("ios");
  expect(Object.keys(e)).not.toContain("email");
  expect(parseClientError({ message: "m", platform: "<script>", browser: 42 })).toMatchObject({ platform: "other", browser: "other", webgl: false });
  const line = JSON.parse(clientErrorLine(e, 0));
  expect(line).toMatchObject({ type: "client-error", at: "1970-01-01T00:00:00.000Z", source: "/dist/main.js:1:2" });
});
