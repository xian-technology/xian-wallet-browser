import { describe, expect, it, vi } from "vitest";
import { canonicalAccountJson, createAccountMaster, oldPhraseKeys, prepareTransaction, publicKeyFromPrivateKey, type XianSignedTransaction } from "@xian-tech/client";
import { mnemonicToSeedSync } from "@scure/bip39";
import {
  WalletController, signingContextForPopup,
  type StoredUnlockedSession, type StoredWalletState, type WalletBackup, type WalletControllerStore, type WalletNetworkClient
} from "../src/index";

const KEY = "11".repeat(32), ADDRESS = publicKeyFromPrivateKey(KEY);
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const PASSWORD = "wallet-password", FILE_PASSWORD = "password of the file";
const SITE = "https://app.example";
const OTHER_RECORD = createAccountMaster("strict-test", ADDRESS, 0, "77".repeat(32), 2).record;
const phraseKey = (account: number, scheme: number) => oldPhraseKeys(mnemonicToSeedSync(PHRASE), account)[scheme]!;

/** A strict network with a list of old addresses, and the browser storage of one wallet. */
class World {
  policy: unknown = { version: 2, transition_chi: 4096, enrollment_open: true };
  listed = new Set([ADDRESS]);
  records = new Map<string, unknown>();
  balances = new Map([[ADDRESS, "100"]]);
  receipts = new Map<string, { success: boolean; message?: unknown }>();
  sent: XianSignedTransaction[] = [];
  answer: () => object = () => ({ submitted: true, admission: "accepted", finalized: false });
  asked: string[] = [];
  state: StoredWalletState | null = null;
  session: StoredUnlockedSession | null = null;
  requests = new Map<string, unknown>();
  approvals = new Map<string, unknown>();
  upgradeNeeded = vi.fn();

  get client(): WalletNetworkClient {
    return {
      getChainId: async () => "strict-test",
      getState: async (contract, variable, [key = ""] = []) => {
        this.asked.push(`${contract}.${variable}`);
        switch (`${contract}.${variable}`) {
          case "_accounts.policy": return this.policy;
          case "_accounts.legacy": return this.listed.has(key) ? true : null;
          case "_accounts.records": return this.records.get(key) ?? null;
          case "currency.balances": return this.balances.has(key) ? { __fixed__: this.balances.get(key) } : null;
          case "chi_cost.S": return 500;
          default: return null;
        }
      },
      getTx: async (hash) => {
        const receipt = this.receipts.get(hash);
        if (!receipt) throw new Error("not found");
        return receipt as never;
      },
      buildTx: async (request) => ({ payload: { chain_id: "strict-test", contract: request.contract, function: request.function, kwargs: request.kwargs, nonce: 0, sender: request.sender, chi_supplied: 100 } }),
      estimateChi: async () => ({ estimated: 50 }),
      broadcastTx: async (tx) => { this.sent.push(tx); return this.answer() as never; },
      getBalance: async () => "100",
      getTokenBalances: async () => ({ available: true, address: "", items: [], total: 0, limit: 0, offset: 0 }),
      getContractMethods: async () => []
    } as unknown as WalletNetworkClient;
  }

  /** The wallet as after a restart of its background worker. */
  get wallet(): WalletController {
    const store = {
      loadState: async () => structuredClone(this.state),
      saveState: async (next: StoredWalletState) => { this.state = structuredClone(next); },
      clearState: async () => { this.state = null; },
      loadUnlockedSession: async () => this.session,
      saveUnlockedSession: async (next: StoredUnlockedSession) => { this.session = next; },
      clearUnlockedSession: async () => { this.session = null; },
      reserveSendNonce: async () => true, releaseSendNonce: async () => {},
      loadRequestState: async (id: string) => this.requests.get(id) ?? null,
      saveRequestState: async (next: { requestId: string }) => { this.requests.set(next.requestId, next); },
      deleteRequestState: async (id: string) => { this.requests.delete(id); },
      listRequestStates: async () => [...this.requests.values()],
      loadApprovalState: async (id: string) => this.approvals.get(id) ?? null,
      saveApprovalState: async (next: { id: string }) => { this.approvals.set(next.id, next); },
      deleteApprovalState: async (id: string) => { this.approvals.delete(id); },
      listApprovalStates: async () => [...this.approvals.values()]
    } as unknown as WalletControllerStore;
    return new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" }, version: "test",
      store, createClient: () => this.client, onUpgradeNeeded: this.upgradeNeeded
    });
  }
  commit(tx = this.sent.at(-1)!): void { this.records.set(tx.payload.sender, structuredClone(tx.payload.kwargs.record)); }
  /** Up to the opened backup file. */
  async saveBackup(): Promise<WalletBackup> {
    const file = await this.wallet.saveUpgradeBackup(FILE_PASSWORD);
    expect(await this.wallet.confirmUpgradeBackup(file, FILE_PASSWORD)).toMatchObject({ state: "open", keys: "saved" });
    return file;
  }
}
async function imported(input: { privateKey?: string; mnemonic?: string } = { privateKey: KEY }): Promise<World> {
  const world = new World();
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

  it("changes the keys from the saved file later, and recovers the account with it in an empty wallet", async () => {
    const world = await imported();
    const file = JSON.stringify(await world.saveBackup(), null, 2);
    await world.wallet.sendUpgrade("8.192");
    world.commit();
    await world.wallet.getUpgrade();
    const upgraded = structuredClone(world.records);

    /** Four steps of Settings, Hybrid account keys. */
    const newKeys = async (wallet: WalletController, operation: "rotate" | "recover", sender: string) => {
      await expect(wallet.accountSecurity({ action: "begin", operation, sender, file, password: "not the password" })).rejects.toThrow("That password is not right.");
      expect(await wallet.accountSecurity({ action: "begin", operation, sender, file, password: FILE_PASSWORD })).toEqual({ sender: ADDRESS, ready: false });
      const master = await wallet.accountSecurity({ action: "export", password: FILE_PASSWORD }) as string;
      await wallet.accountSecurity({ action: "verify", password: FILE_PASSWORD, file: master });
      await wallet.accountSecurity({ action: "submit" });
    };
    const { wallet } = world;
    await newKeys(wallet, "rotate", ADDRESS);
    expect(world.sent.at(-1)!.payload).toMatchObject({ sender: ADDRESS, function: "rotate" });
    world.commit();
    expect(await wallet.accountSecurity({ action: "status" })).toMatchObject({ status: "active" });
    // Its keys are replaced now, so the file is worth nothing anymore.
    await expect(wallet.accountSecurity({ action: "begin", operation: "rotate", file, password: FILE_PASSWORD })).rejects.toThrow(/not the current keys/);

    const empty = new World();
    await empty.wallet.createOrImportWallet({ password: PASSWORD });
    empty.records = upgraded;
    const own = empty.state!.publicKey!, second = empty.wallet;
    await expect(second.accountSecurity({ action: "begin", operation: "rotate", sender: own, file, password: FILE_PASSWORD })).rejects.toThrow("backup belongs to another account");
    await newKeys(second, "recover", own);
    expect(empty.sent.at(-1)!.payload).toMatchObject({ sender: ADDRESS, function: "recover" });
    empty.commit();
    await second.accountSecurity({ action: "activate", sender: ADDRESS });
    await pay(empty);
    expect(empty.sent.at(-1)!.payload.sender).toBe(ADDRESS);
    expect(empty.sent.at(-1)!.metadata.tx_format).toBe("xian_account_v2");
  });

  it("restores spending from the saved file", async () => {
    const world = await imported();
    const file = JSON.stringify(await world.saveBackup());
    await world.wallet.sendUpgrade("8.192");
    world.commit();
    const empty = new World();
    await empty.wallet.createOrImportWallet({ password: PASSWORD });
    empty.records = world.records;
    await empty.wallet.accountSecurity({ action: "restore", file, password: FILE_PASSWORD });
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
    expect(accounts.map(({ index, publicKey }) => [index, publicKey])).toEqual([
      [0, publicKeyFromPrivateKey(phraseKey(0, 0))], [2, publicKeyFromPrivateKey(today)],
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
    await world.wallet.addAccount();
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
    const payload = { chain_id: "strict-test", contract: "currency", function: "transfer", kwargs: {}, nonce: 0, sender: ADDRESS, chi_supplied: 100 };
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
    const receive = world.wallet.accountSecurity({ action: "receive" });
    if (allowed) expect(await receive).toBe(ADDRESS);
    else await expect(receive).rejects.toThrow(/Don't send anything here|only that person/);
  });

  it("asks a network without the list only once and changes nothing there", async () => {
    const world = await imported();
    world.policy = null;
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

  it("does not make a second set of keys on the page for account keys", async () => {
    const world = await imported();
    await expect(world.wallet.accountSecurity({ action: "begin", operation: "enroll" })).rejects.toThrow(/Protect your account/);
    expect(await world.wallet.accountSecurity({ action: "begin", operation: "create" })).toMatchObject({ ready: false });
  });

  it("does nothing for a locked wallet", async () => {
    const world = await imported();
    await world.wallet.lockWallet();
    await expect(world.wallet.getUpgrade()).rejects.toThrow(/locked/);
    await expect(world.wallet.saveUpgradeBackup(FILE_PASSWORD)).rejects.toThrow(/locked/);
  });
});
