import { expect, it } from "vitest";

import { parseWatchedAsset } from "../src/watched-asset";

it("takes blank texts for missing ones and trims the others", () => {
  expect(parseWatchedAsset({ options: { contract: " con_token ", name: "  ", symbol: " TKN ", decimals: 0 } }))
    .toEqual({ contract: "con_token", name: undefined, symbol: "TKN", icon: undefined, decimals: 0 });
});
