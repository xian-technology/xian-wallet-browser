import { describe, expect, it } from "vitest";
import { XianAccount, canonicalAccountJson, createAccountMaster, oldPhraseKeys, prepareTransaction, publicKeyFromPrivateKey } from "@xian-tech/client";
import { mnemonicToSeedSync } from "@scure/bip39";
import { signingContextForPopup } from "../src/index";
import { ADDRESS, FILE_PASSWORD, KEY, PASSWORD, PHRASE, World } from "./world";

const SITE = "https://app.example";
const OTHER_RECORD = createAccountMaster("xian-local-1", ADDRESS, 0, "77".repeat(32), 2).record;
const phraseKey = (account: number, scheme: number) => oldPhraseKeys(mnemonicToSeedSync(PHRASE), account)[scheme]!;

async function imported(input: { privateKey?: string; mnemonic?: string } = { privateKey: KEY }, world = new World()): Promise<World> {
  await world.wallet.createOrImportWallet({ password: PASSWORD, ...input });
  return world;
}
const pay = async (world: World) => world.wallet.sendDirectTransaction({
  contract: "currency", function: "transfer", kwargs: { to: "x", amount: 1 }, chi: 100,
  reviewedContext: signingContextForPopup(await world.wallet.getPopupState())
});

describe("the way of an old account to its new keys", { timeout: 60_000 }, () => {
  it("protects an imported account, which then pays with its new keys, also after a lock", async () => {
    const world = await imported();
    expect(await world.wallet.getUpgrade()).toEqual({ publicKey: ADDRESS, others: [], state: "open", cost: "8.192", balance: "100", missing: null, left: "91.808", keys: "none" });
    await expect(world.wallet.sendUpgrade("8.192")).rejects.toMatchObject({ code: "backup_missing" });
    const file = await world.saveBackup();
    expect(world.sent).toEqual([]);
    expect(await world.wallet.sendUpgrade("8.192")).toMatchObject({ state: "sent" });
    world.commit();
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "done" });
    await world.wallet.lockWallet();
    await world.wallet.unlockWallet(PASSWORD);
    await pay(world);
    expect(world.sent.at(-1)!.metadata.tx_format).toBe("xian_account_v2");
    expect(world.state!.publicKey).toBe(ADDRESS);

    // The file alone brings the account back, on an empty device, although it is older than the upgrade.
    const phone = new World();
    Object.assign(phone, { records: world.records });
    await phone.wallet.importWalletBackup(file, FILE_PASSWORD);
    expect(await phone.wallet.getUpgrade()).toMatchObject({ publicKey: ADDRESS, state: "done" });
    await pay(phone);
    expect(phone.sent.at(-1)!.metadata.tx_format).toBe("xian_account_v2");
  });

  it("changes the keys later with the saved file, and the new file opens the account in an empty wallet", async () => {
    const world = await imported();
    const { wallet } = world;
    const file = JSON.stringify(await world.saveBackup(), null, 2);
    await wallet.sendUpgrade("8.192");
    world.commit();
    expect(await wallet.getKeyChange()).toMatchObject({ publicKey: ADDRESS, state: "from_file", again: { state: "open", keys: "none" } });
    const next = await wallet.saveKeyChangeBackup(FILE_PASSWORD);
    expect(await wallet.confirmKeyChange(next, FILE_PASSWORD)).toMatchObject({ state: "from_file", again: { keys: "saved" } });
    await expect(wallet.sendKeyChange("8.192")).rejects.toMatchObject({ code: "old_file_missing" });
    await expect(wallet.sendKeyChange("8.192", { file: next, password: FILE_PASSWORD })).rejects.toMatchObject({ code: "old_file_missing" });
    await expect(wallet.sendKeyChange("8.192", { file, password: "not the password" })).rejects.toThrow("That password is not right.");
    expect(world.sent).toHaveLength(1);
    expect(await wallet.sendKeyChange("8.192", { file, password: FILE_PASSWORD })).toMatchObject({ state: "sent" });
    expect(world.sent.at(-1)!.payload).toMatchObject({ sender: ADDRESS, function: "rotate" });
    world.commit();
    expect(await wallet.getKeyChange()).toMatchObject({ state: "from_file", again: { keys: "none" } });

    const empty = new World();
    await empty.wallet.createOrImportWallet({ password: PASSWORD });
    empty.records = world.records;
    // Its keys are replaced now, so the first file is worth nothing anymore.
    await expect(empty.wallet.openAccountFile(file, FILE_PASSWORD)).rejects.toThrow(/not the current keys/);
    expect(await empty.wallet.openAccountFile(next, FILE_PASSWORD)).toEqual({ publicKey: ADDRESS });
    await pay(empty);
    expect(empty.sent.at(-1)!.payload.sender).toBe(ADDRESS);
    expect(empty.sent.at(-1)!.metadata.tx_format).toBe("xian_account_v2");

    // Its place in the wallet outlasts a lock and a backup of the whole wallet.
    await empty.wallet.lockWallet();
    await empty.wallet.unlockWallet(PASSWORD);
    const restored = new World();
    restored.records = world.records;
    await restored.wallet.importWalletBackup(await empty.wallet.exportWallet(FILE_PASSWORD), FILE_PASSWORD);
    expect((await restored.wallet.getPopupState()).publicKey).toBe(ADDRESS);
    await pay(restored);
    expect(restored.sent.at(-1)!.payload.sender).toBe(ADDRESS);
  });

  it("opens an account from the saved file beside those of the wallet, once", async () => {
    const world = await imported();
    const file = JSON.stringify(await world.saveBackup());
    await world.wallet.sendUpgrade("8.192");
    world.commit();
    const empty = new World();
    await empty.wallet.createOrImportWallet({ password: PASSWORD });
    empty.records = world.records;
    for (let i = 0; i < 2; i++) expect(await empty.wallet.openAccountFile(file, FILE_PASSWORD)).toEqual({ publicKey: ADDRESS });
    const { accounts, publicKey } = await empty.wallet.getPopupState();
    expect([publicKey, accounts.map(({ name }) => name)]).toEqual([ADDRESS, ["Account 1", "Recovered account"]]);
    await pay(empty);
    expect(empty.sent.at(-1)!.payload.sender).toBe(ADDRESS);
  });

  it("keeps one set of keys through any number of files, restarts and refusals", async () => {
    const world = await imported();
    const first = await world.wallet.saveUpgradeBackup(FILE_PASSWORD);
    await world.wallet.saveUpgradeBackup("another password");
    await expect(world.wallet.confirmUpgradeBackup(first, "not the password")).rejects.toThrow("That password is not right.");
    await world.wallet.confirmUpgradeBackup(first, FILE_PASSWORD);
    world.answer = () => ({ submitted: true, admission: "rejected", message: "nonce is used" });
    await expect(world.wallet.sendUpgrade("8.192")).rejects.toMatchObject({ code: "refused" });
    world.answer = () => { throw new Error("connection lost"); };
    expect(await world.wallet.sendUpgrade("8.192")).toMatchObject({ state: "sent" });
    world.answer = () => ({ submitted: true, admission: "accepted" });
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "sent" });
    expect(world.sent).toHaveLength(3);
    expect(world.sent[2]).toEqual(world.sent[1]);
    expect(new Set(world.sent.map((tx) => canonicalAccountJson(tx.payload.kwargs.record))).size).toBe(1);
    // A block took it and it failed: the holder is told once and decides again.
    world.receipts.set(prepareTransaction(world.sent[2]!).txHash, { success: false, message: "out of chi" });
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "open", keys: "saved", error: expect.stringContaining("out of chi") });
    expect(await world.wallet.getUpgrade()).not.toHaveProperty("error");
    expect(world.sent).toHaveLength(3);
  });

  it("does not ask to try again when the network refused because the time is over", async () => {
    const world = await imported();
    await world.saveBackup();
    await world.wallet.sendUpgrade("8.192");
    world.policy = { version: 2, transition_chi: 4096, enrollment_open: false };
    world.receipts.set(prepareTransaction(world.sent[0]!).txHash, { success: false, message: "legacy enrollment is unavailable" });
    const upgrade = await world.wallet.getUpgrade();
    expect(upgrade).toMatchObject({ state: "closed" });
    expect(upgrade).not.toHaveProperty("error");
  });

  it("does not take a backup of another wallet or one from before the new keys", async () => {
    const world = await imported();
    const early = await world.wallet.exportWallet(FILE_PASSWORD);
    await world.wallet.saveUpgradeBackup(FILE_PASSWORD);
    const other = await imported();
    const foreign = await other.wallet.saveUpgradeBackup(FILE_PASSWORD);
    for (const file of [early, foreign])
      await expect(world.wallet.confirmUpgradeBackup(file, FILE_PASSWORD)).rejects.toMatchObject({ code: "backup_missing" });
    expect(await world.wallet.getUpgrade()).toMatchObject({ keys: "created" });
  });

  it("finds every listed account of a phrase, whichever wallet made it, and shows the first", async () => {
    const world = new World();
    const [today, june, python] = [phraseKey(2, 0), phraseKey(0, 1), phraseKey(3, 3)];
    world.listed = new Set([today, june, python].map(publicKeyFromPrivateKey));
    world.listed.forEach((address) => world.balances.set(address, "50"));
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    const upgrade = await world.wallet.getUpgrade();
    expect(upgrade).toMatchObject({ publicKey: publicKeyFromPrivateKey(today), state: "open", others: ["Account 3", "Account 4"] });
    const { accounts, activeAccountIndex } = await world.wallet.getPopupState();
    expect(activeAccountIndex).toBe(2);
    // The first account of the phrase isn't listed, so it has its new address. The third one has both.
    expect(accounts.map(({ index, publicKey }) => [index, publicKey])).toEqual([
      [0, XianAccount.fromPhrase(PHRASE).address], [2, publicKeyFromPrivateKey(today)], [2, XianAccount.fromPhrase(PHRASE, 2).address],
      [3, publicKeyFromPrivateKey(june)], [4, publicKeyFromPrivateKey(python)]
    ]);
    // Each goes its own way, with its own key.
    await world.wallet.switchAccount(3);
    await world.saveBackup();
    await world.wallet.sendUpgrade("8.192");
    world.commit();
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "done", others: ["Account 2", "Account 4"] });
    await pay(world);
    expect(world.sent.at(-1)!.payload.sender).toBe(publicKeyFromPrivateKey(june));
    // The search happens once, and a removed account stays away.
    await world.wallet.removeAccount(4);
    world.asked = [];
    expect((await world.wallet.getUpgrade()).others).toEqual(["Account 2"]);
    expect(world.asked.filter((read) => read === "_accounts.legacy").length).toBeLessThan(5);
  });

  it("shows the account that was found with its own key, and leaves out those that are protected", async () => {
    const world = new World(), [june, slip] = [phraseKey(0, 1), phraseKey(0, 2)];
    world.listed = new Set([june, slip].map(publicKeyFromPrivateKey));
    world.listed.forEach((address) => world.balances.set(address, "50"));
    const wallet = world.wallet;
    await wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    await wallet.confirmUpgradeBackup(await wallet.saveUpgradeBackup(FILE_PASSWORD), FILE_PASSWORD);
    await wallet.sendUpgrade("8.192");
    expect(world.sent[0]!.payload.sender).toBe(publicKeyFromPrivateKey(june));
    expect((await wallet.getUpgrade()).others).toHaveLength(1);
    world.records.set(publicKeyFromPrivateKey(slip), OTHER_RECORD);
    expect((await wallet.getUpgrade()).others).toEqual([]);
  });

  it("stays on the account in use if that one is listed", async () => {
    const world = new World();
    world.listed = new Set([phraseKey(0, 0), phraseKey(1, 0)].map(publicKeyFromPrivateKey));
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    await world.wallet.switchAccount(1);
    expect(await world.wallet.getUpgrade()).toMatchObject({ publicKey: publicKeyFromPrivateKey(phraseKey(1, 0)), others: ["Account 1"] });
  });

  it("searches on a network that asks for new keys only later", async () => {
    const world = new World(), policy = world.policy;
    world.listed = new Set([publicKeyFromPrivateKey(phraseKey(0, 1))]);
    world.policy = null;
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    expect(await world.wallet.getUpgrade()).toMatchObject({ state: "none" });
    world.policy = policy;
    expect(await world.wallet.getUpgrade()).toMatchObject({ publicKey: [...world.listed][0], state: "open" });
  });

  it("looks again when the search was interrupted", async () => {
    const world = new World();
    world.listed = new Set([publicKeyFromPrivateKey(phraseKey(0, 1))]);
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    const listed = world.listed;
    world.listed = { has: () => { throw new Error("node is down"); } } as never;
    await expect(world.wallet.getUpgrade()).rejects.toThrow("node is down");
    world.listed = listed;
    expect(await world.wallet.getUpgrade()).toMatchObject({ publicKey: [...listed][0], state: "open" });
  });

  it.each(["0x", "0X"])("imports a key in every form in which it was exported (%s)", async (prefix) => {
    for (const text of [prefix + KEY.toUpperCase(), prefix + KEY + ADDRESS])
      expect((await imported({ privateKey: text })).state!.publicKey).toBe(ADDRESS);
    await expect(imported({ privateKey: KEY + KEY })).rejects.toThrow("A private key has 64 characters");
  });

  it("refuses to send, to estimate and to sign for a site, says why and leads to the step", async () => {
    const world = await imported();
    const why = /needs new keys before it can send/;
    await expect(pay(world)).rejects.toThrow(why);
    await expect(world.wallet.estimateTransactionChi({ contract: "currency", function: "transfer", kwargs: {} })).rejects.toThrow(why);
    expect(world.upgradeNeeded).not.toHaveBeenCalled();
    const connect = await world.wallet.startProviderRequest("connect", SITE, { method: "xian_requestAccounts" });
    await world.wallet.resolveApproval((connect as { approvalId: string }).approvalId, true);
    const intent = { contract: "currency", function: "transfer", kwargs: {}, chi: 100 };
    const payload = { chain_id: "xian-local-1", contract: "currency", function: "transfer", kwargs: {}, nonce: 0, sender: ADDRESS, chi_supplied: 100 };
    for (const request of [
      { method: "xian_sendCall", params: [{ intent }] },
      { method: "xian_signMessage", params: [{ message: "hello" }] },
      { method: "xian_signTransaction", params: [{ tx: { payload } }] },
      { method: "xian_sendTransaction", params: [{ tx: { payload } }] },
      { method: "xian_prepareTransaction", params: [{ intent }] }
    ]) {
      world.upgradeNeeded.mockClear();
      const answer = await world.wallet.startProviderRequest(`request ${request.method}`, SITE, request);
      expect(answer).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(why) } });
      expect(world.upgradeNeeded).toHaveBeenCalledTimes(1);
    }
    expect(world.approvals.size).toBe(0);
    expect(world.sent).toEqual([]);
  });

  it.each([
    ["listed", true, () => {}],
    ["listed and too poor for the step", true, (world: World) => { world.balances.clear(); }],
    ["not listed", false, (world: World) => { world.listed.clear(); }],
    ["too late", false, (world: World) => { world.policy = { version: 2, transition_chi: 4096, enrollment_open: false }; }],
    ["protected elsewhere", false, (world: World) => { world.records.set(ADDRESS, OTHER_RECORD); }]
  ])("lets an account receive only where the money is not lost: %s", async (_what, allowed, change) => {
    const world = await imported();
    change(world);
    const receive = world.wallet.receiveAddress();
    if (allowed) expect(await receive).toBe(ADDRESS);
    else await expect(receive).rejects.toThrow(/Don't send anything here|only that person/);
  });

  it("asks a network without the list only once and changes nothing there", async () => {
    const world = new World();
    world.policy = null;
    await imported(undefined, world);
    expect(await world.wallet.getUpgrade()).toEqual({ publicKey: ADDRESS, others: [], state: "none" });
    const wallet = world.wallet, send = async () => wallet.sendDirectTransaction({
      contract: "currency", function: "transfer", kwargs: {}, chi: 100, reviewedContext: signingContextForPopup(await wallet.getPopupState())
    });
    const readsOfPolicy = async () => {
      world.asked = [];
      await send();
      return world.asked.filter((read) => read === "_accounts.policy").length;
    };
    const first = await readsOfPolicy();
    expect(await readsOfPolicy()).toBeLessThan(first);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[0]!.metadata).toEqual({ signature: expect.any(String) });
    expect(world.asked).not.toContain("_accounts.legacy");
  });

  it("does nothing for a locked wallet", async () => {
    const world = await imported();
    await world.wallet.lockWallet();
    await expect(world.wallet.getUpgrade()).rejects.toThrow(/locked/);
    await expect(world.wallet.saveUpgradeBackup(FILE_PASSWORD)).rejects.toThrow(/locked/);
  });
});
