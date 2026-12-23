import { describe, expect, it } from "vitest";

import { accountSealCells, renderAccountSeal } from "./account-seal";

const alice = "91dfe41572981738fc019e076818941be14479f415bd2fedd2bbec5abd578f08";
const bob = "a1dfe41572981738fc019e076818941be14479f415bd2fedd2bbec5abd578f08";

describe("accountSealCells", () => {
  it("carves the same seal for an address every time and another for a near twin", () => {
    expect(accountSealCells(alice)).toEqual(accountSealCells(alice));
    expect(accountSealCells(alice)).not.toEqual(accountSealCells(bob));
  });

  it("mirrors every row, so the seal reads as one mark", () => {
    for (const row of accountSealCells(alice)) {
      expect(row).toHaveLength(5);
      expect([...row].reverse()).toEqual(row);
    }
  });

  it("never leaves a seal blank or solid", () => {
    for (const address of ["", "0".repeat(64), "f".repeat(64), alice, bob, "con_multisig"]) {
      const inked = accountSealCells(address).flat().filter(Boolean).length;
      expect(inked).toBeGreaterThan(4);
      expect(inked).toBeLessThan(21);
    }
  });
});

describe("renderAccountSeal", () => {
  it("draws one square per inked cell and stays silent to screen readers", () => {
    const inked = accountSealCells(alice).flat().filter(Boolean).length;
    const svg = renderAccountSeal(alice);
    expect(svg.match(/h1v1h-1z/g)).toHaveLength(inked);
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).not.toContain("<img");
  });

  it("lays the account's picture over the seal, which stays if the picture does not load", () => {
    const html = renderAccountSeal(alice, 'https://a.example/"><script>');
    expect(html).toContain("h1v1h-1z");
    expect(html).toContain('<img data-avatar-image src="https://a.example/&quot;&gt;&lt;script&gt;" alt="" />');
  });
});
