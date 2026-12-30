import { expect, test } from "bun:test";
import { bluetoothPlatform } from "./platform";

test("iPhone and iPad (which reports a Mac) need a Bluetooth browser; Linux needs Chrome's flag", () => {
  expect(bluetoothPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15")).toBe("ios");
  expect(bluetoothPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 5)).toBe("ios");
  expect(bluetoothPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0", 0)).toBe("other");
  expect(bluetoothPlatform("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0")).toBe("linux");
  expect(bluetoothPlatform("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0")).toBe("other");
  expect(bluetoothPlatform("Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 Chrome/140.0")).toBe("other");
});
