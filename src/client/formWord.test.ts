import { expect, test } from "bun:test";
import { formWord } from "./formWord";

test("form's word is the shown number's: +15 is Rested whether 15.3 or 15, −10 Steady whether −10 or −10.4", () => {
  expect(formWord(15.3)).toBe(formWord(15));
  expect(formWord(15.3)).toBe("Rested");
  expect(formWord(5.4)).toBe("Steady");
  expect(formWord(-10.4)).toBe("Steady");
  expect(formWord(15.6)).toBe("Fresh");
});
