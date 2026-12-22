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
});
