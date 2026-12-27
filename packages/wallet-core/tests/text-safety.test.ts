import { describe, expect, it } from "vitest";

import { revealHiddenCharacters } from "../src/text-safety";

describe("hidden character reveal", () => {
  it("marks every character Unicode calls invisible and no visible one", () => {
    for (let code = 0; code <= 0x10ffff; code += 1) {
      const character = String.fromCodePoint(code);
      const invisible = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\u2800]/u.test(character);
      const layout = ["\t", "\n", "\r", "\uFE0E", "\uFE0F"].includes(character);
      const revealed = revealHiddenCharacters(character) !== character;
      if (invisible && !layout) expect({ code, revealed }).toEqual({ code, revealed: true });
      if (layout || (/[\p{L}\p{N}\p{P}\p{S}]/u.test(character) && !invisible)) {
        if (revealed) throw new Error(`U+${code.toString(16)} is visible`);
      }
    }
  });

  // A site could push the rest of a message out of the visible part.
  it.each([
    ["Sign in.\n" + "\n".repeat(40) + "Pay Mallory", "Sign in. [41 blank characters] Pay Mallory"],
    ["Sign in." + "\u00a0".repeat(3000) + "Pay Mallory", "Sign in. [3000 blank characters] Pay Mallory"],
    ["Sign in." + " \n\t".repeat(5) + "Pay Mallory", "Sign in. [15 blank characters] Pay Mallory"],
    ["Sign in." + " ".repeat(40) + "Pay Mallory", "Sign in. [40 blank characters] Pay Mallory"]
  ])("marks a blank that could hide what follows", (text, shown) => {
    expect(revealHiddenCharacters(text)).toBe(shown);
  });

  it("keeps ordinary paragraphs and indentation", () => {
    const text = "one\n\n\n\n  two\n" + " ".repeat(38) + "three";
    expect(revealHiddenCharacters(text)).toBe(text);
  });
});
