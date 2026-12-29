import { expect, it } from "vitest";

import { isAccountFile } from "./backup-file";

it("tells the file of one account from that of a whole wallet", () => {
  for (const kind of ["xian-account-master-encrypted", "xian-account-backup-encrypted"]) {
    expect(isAccountFile(JSON.stringify({ kind }))).toBe(true);
    expect(isAccountFile(JSON.stringify({ kind }, null, 2))).toBe(true);
  }
  expect(isAccountFile(JSON.stringify({ kind: "xian-wallet-backup" }))).toBe(false);
});
