import { beforeEach, describe, expect, it, vi } from "vitest";
import { XianAccount, prepareTransaction } from "@xian-tech/client";
import { signingContextForPopup } from "../src/index";
import { ADDRESS, FILE_PASSWORD, KEY, PASSWORD, PHRASE, World } from "./world";

const FIRST = XianAccount.fromPhrase(PHRASE, 0), SECOND = XianAccount.fromPhrase(PHRASE, 1), ME = FIRST.address;
let world: World;

/** A wallet from the twelve words whose first account has sent something. */
async function phraseWallet(records = new Map<string, unknown>([[ME, FIRST.record]])): Promise<World> {
  const next = new World();
  Object.assign(next, { records, listed: new Set(), balances: new Map([[ME, "20"], [SECOND.address, "5"]]) });
  await next.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
  return next;
}
const pay = async ({ wallet }: World) => wallet.sendDirectTransaction({
  contract: "currency", function: "transfer", kwargs: { to: "x", amount: 1 }, chi: 100,
  reviewedContext: signingContextForPopup(await wallet.getPopupState())
});
const file = async ({ wallet }: World) => {
  const saved = await wallet.saveKeyChangeBackup(FILE_PASSWORD);
  expect(await wallet.confirmKeyChange(saved, FILE_PASSWORD)).toMatchObject({ state: "open", keys: "saved" });
  return saved;
};
const shown = async ({ wallet }: World) => {
  const { publicKey, activeAccountIndex, accounts } = await wallet.getPopupState();
  return { publicKey, activeAccountIndex, accounts: accounts.map((account) => [account.index, account.name, account.publicKey]) };
};
beforeEach(async () => { world = await phraseWallet(); });

describe("other keys for an account of the twelve words", { timeout: 60_000 }, () => {
  it("replaces them without an old file, keeps name and place, and pays with the new ones after a lock", async () => {
    await world.wallet.renameAccount(0, "Savings");
    const before = await shown(world);
    expect(await world.wallet.getKeyChange()).toEqual({ publicKey: ME, state: "open", cost: "8.192", balance: "20", missing: null, left: "11.808", keys: "none" });
    await expect(world.wallet.sendKeyChange("8.192")).rejects.toMatchObject({ code: "backup_missing" });
    await expect(world.wallet.saveKeyChangeBackup("short")).rejects.toThrow("The password needs at least 12 characters.");
    expect(await world.wallet.getKeyChange()).toMatchObject({ keys: "none" });
    await file(world);
    await expect(world.wallet.sendKeyChange("8")).rejects.toMatchObject({ code: "price_changed" });
    expect(world.sent).toEqual([]);
    expect(await world.wallet.sendKeyChange("8.192")).toEqual({ publicKey: ME, state: "sent" });
    expect(world.sent[0]!.payload).toMatchObject({ sender: ME, function: "rotate" });
    await expect(pay(world)).rejects.toThrow(/The network is working on it|changing the keys/);
    world.commit();
    expect(await world.wallet.getKeyChange()).toMatchObject({ publicKey: ME, state: "changed" });
    await world.wallet.lockWallet();
    await world.wallet.unlockWallet(PASSWORD);
    expect(await shown(world)).toEqual(before);
    await pay(world);
    expect(world.sent.at(-1)!.payload.sender).toBe(ME);
    expect(await world.wallet.receiveAddress()).toBe(ME);
  });

  it("comes back from words and file, not from the words alone, and leaves the other accounts alone", async () => {
    const saved = await file(world);
    await world.wallet.sendKeyChange("8.192");
    world.commit();

    const phone = await phraseWallet(world.records);
    expect(await phone.wallet.getUpgrade()).toMatchObject({ publicKey: ME, state: "replaced" });
    await expect(pay(phone)).rejects.toThrow(/backup file that was saved/);
    await expect(phone.wallet.receiveAddress()).rejects.toThrow(/backup file/);
    await expect(phone.wallet.openChangedKeys(saved, "not the password")).rejects.toThrow("That password is not right.");
    const before = await shown(phone);
    expect(await phone.wallet.openChangedKeys(saved, FILE_PASSWORD)).toMatchObject({ publicKey: ME, state: "done" });
    expect(await shown(phone)).toEqual(before);
    await pay(phone);
    expect(phone.sent).toHaveLength(1);

    await phone.wallet.addAccount();
    await phone.wallet.switchAccount(1, SECOND.address);
    expect((await shown(phone)).publicKey).toBe(SECOND.address);
    expect(await phone.wallet.getKeyChange()).toEqual({ publicKey: SECOND.address, state: "unused" });
    await expect(phone.wallet.openChangedKeys(saved, FILE_PASSWORD)).rejects.toThrow("This file belongs to another account.");
    await pay(phone);
    expect(phone.sent.at(-1)!.payload.sender).toBe(SECOND.address);
  });

  it("comes back from the backup file of the whole wallet too", async () => {
    await file(world);
    await world.wallet.sendKeyChange("8.192");
    world.commit();
    await world.wallet.getKeyChange();
    const whole = JSON.stringify(await world.wallet.exportWallet(FILE_PASSWORD)), phone = await phraseWallet(world.records);
    expect(await phone.wallet.openChangedKeys(whole, FILE_PASSWORD)).toMatchObject({ publicKey: ME, state: "done" });
  });

  it("tells a wallet that is open elsewhere with the same words", async () => {
    const other = await phraseWallet(world.records);
    await pay(other);
    await file(world);
    await world.wallet.sendKeyChange("8.192");
    world.commit();
    expect(await other.wallet.getUpgrade()).toMatchObject({ state: "replaced" });
    expect(await other.wallet.getKeyChange()).toEqual({ publicKey: ME, state: "replaced" });
    await expect(pay(other)).rejects.toThrow(/keys of this account were changed|backup file/);
    expect(other.sent).toHaveLength(1);
  });

  it("goes on with one set of keys after a restart, a lost answer and a refusal", async () => {
    const first = await world.wallet.saveKeyChangeBackup(FILE_PASSWORD);
    await world.wallet.saveKeyChangeBackup("another password");
    await world.wallet.confirmKeyChange(first, FILE_PASSWORD);
    world.answer = () => { throw new Error("connection lost"); };
    expect(await world.wallet.sendKeyChange("8.192")).toMatchObject({ state: "sent" });
    world.answer = () => ({ submitted: true, admission: "accepted" });
    // The home page goes on with it as well.
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "sent" });
    expect(world.sent[1]).toEqual(world.sent[0]);
    world.receipts.set(prepareTransaction(world.sent[0]!).txHash, { success: false, message: "out of chi" });
    expect(await world.wallet.getKeyChange()).toMatchObject({ state: "open", keys: "saved", error: expect.stringContaining("out of chi") });
    expect(await world.wallet.getKeyChange()).not.toHaveProperty("error");
    await world.wallet.sendKeyChange("8.192");
    expect(world.sent.at(-1)!.payload.kwargs).toEqual(world.sent[0]!.payload.kwargs);
  });

  it("changes them again with the file from before, and says why if the network refuses", async () => {
    const before = await file(world);
    await world.wallet.sendKeyChange("8.192");
    world.commit();
    await world.wallet.getKeyChange();
    const old = { file: before, password: FILE_PASSWORD };
    const newer = await world.wallet.saveKeyChangeBackup(FILE_PASSWORD);
    await world.wallet.confirmKeyChange(newer, FILE_PASSWORD);
    await expect(world.wallet.sendKeyChange("8.192")).rejects.toMatchObject({ code: "old_file_missing" });
    await expect(world.wallet.sendKeyChange("8.192", { ...old, file: newer })).rejects.toMatchObject({ code: "old_file_missing" });
    expect(await world.wallet.sendKeyChange("8.192", old)).toMatchObject({ state: "sent" });
    world.receipts.set(prepareTransaction(world.sent.at(-1)!).txHash, { success: false, message: "out of chi" });
    expect(await world.wallet.getKeyChange()).toMatchObject({ state: "changed", again: { keys: "saved" }, error: expect.stringContaining("out of chi") });
  });

  it("is not for an account that never sent anything, nor for one of a private key", async () => {
    const fresh = await phraseWallet(new Map());
    expect(await fresh.wallet.getKeyChange()).toEqual({ publicKey: ME, state: "unused" });
    await expect(fresh.wallet.saveKeyChangeBackup(FILE_PASSWORD)).rejects.toMatchObject({ code: "unused" });
    const old = new World();
    await old.wallet.createOrImportWallet({ password: PASSWORD, privateKey: KEY });
    expect(await old.wallet.getKeyChange()).toEqual({ publicKey: ADDRESS, state: "not_from_phrase" });
  });

  it.each(["while the file is made", "before it is handed over"])("releases no file if the wallet is locked %s", async (when) => {
    const { wallet } = world;
    const clientOf = world.clientOf.bind(world);
    const early = when === "while the file is made";
    let locked = false;
    // The balance is read once before the file is made, and once after.
    let reads = 0;
    vi.spyOn(world, "clientOf").mockImplementation((url) => {
      const client = clientOf(url), { getState } = client;
      client.getState = async (contract, variable, keys) => {
        if (contract === "currency" && ++reads === 2 && !early) { await wallet.lockWallet(); locked = true; }
        return getState!(contract, variable, keys);
      };
      return client;
    });
    const refused = expect(wallet.saveKeyChangeBackup(FILE_PASSWORD)).rejects.toThrow(/locked|changed/);
    if (early) {
      await expect.poll(() => world.state!.encryptedAccountVault, { interval: 1 }).toBeTruthy();
      await wallet.lockWallet();
      locked = true;
    }
    await refused;
    expect(locked).toBe(true);
  });

  it("sends nothing if the wallet is locked while it signs", async () => {
    await file(world);
    const { wallet } = world, clientOf = world.clientOf.bind(world);
    vi.spyOn(world, "clientOf").mockImplementation((url) => {
      const client = clientOf(url), { buildTx } = client;
      client.buildTx = async (request) => { await wallet.lockWallet(); return buildTx(request); };
      return client;
    });
    await expect(wallet.sendKeyChange("8.192")).rejects.toThrow(/locked|changed/);
    expect(world.sent).toEqual([]);
  });
});
