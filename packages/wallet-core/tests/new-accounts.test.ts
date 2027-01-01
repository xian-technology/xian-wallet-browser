import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_TEXT, XianAccount, oldPhraseKeys, publicKeyFromPrivateKey } from "@xian-tech/client";
import { mnemonicToSeedSync } from "@scure/bip39";
import { signingContextForPopup, type WalletController } from "../src/index";
import { ADDRESS, FILE_PASSWORD, KEY, PASSWORD, PHRASE, World } from "./world";

const NEW = (number: number, phrase = PHRASE) => XianAccount.fromPhrase(phrase, number).address;
const OLD = (number: number, phrase = PHRASE) => publicKeyFromPrivateKey(oldPhraseKeys(mnemonicToSeedSync(phrase), number)[0]!);
const isOpening = (tx = world.sent[0]!) => (tx.metadata.auth as { scheme?: string }).scheme === "xian_account_opening_v1";
const SITE = "https://app.example";
let world: World;
beforeEach(() => { world = new World(); });

const send = async (wallet: WalletController) => wallet.sendDirectTransaction({
  contract: "currency", function: "transfer", kwargs: { to: "x", amount: 1 }, chi: 100,
  reviewedContext: signingContextForPopup(await wallet.getPopupState())
});
/** What the wallet shows, after a restart of its worker. */
const shown = async () => {
  const { publicKey, missingAddress, accounts } = await world.wallet.getPopupState();
  return { publicKey, missingAddress, list: accounts.map(({ name, publicKey: address }) => [name, address]) };
};
const connect = async (wallet = world.wallet) => {
  const start = await wallet.startProviderRequest("connect", SITE, { method: "xian_requestAccounts" });
  await wallet.resolveApproval((start as { approvalId: string }).approvalId, true);
};
const ask = async (method: string, params?: unknown[]) => {
  const answer = await world.wallet.startProviderRequest(`${method}-${Math.random()}`, SITE, { method, params } as never);
  return answer.status === "fulfilled" ? answer.result : answer;
};
const OLD_NETWORK = { id: "old", name: "Old", chainId: "old-test", rpcUrl: World.OLD_NODE };

it("shows no block explorer for a network that was saved without one", async () => {
  await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
  await world.wallet.saveNetworkPreset({ ...OLD_NETWORK, makeActive: true });
  expect((await world.wallet.getPopupState()).dashboardUrl).toBeUndefined();
}, 60_000);

describe("the chain of the network in use", { timeout: 60_000 }, () => {
  it("keeps the expected chain ID offline and distinguishes it from the resolved ID", async () => {
    world.down = true;
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    expect(await world.wallet.getPopupState()).toMatchObject({ knownChainId: world.chain, resolvedChainId: undefined });
    world.down = false;
    const { knownChainId, resolvedChainId } = await world.wallet.getPopupState();
    expect(knownChainId).toBe(resolvedChainId);
    expect(knownChainId).toBeTruthy();
    world.down = true;
    expect(await world.wallet.getPopupState()).toMatchObject({ knownChainId, resolvedChainId: undefined });
  });
});

describe("a new account", { timeout: 60_000 }, () => {
  it("has its address at once, sends like any other, and comes back from twelve words", async () => {
    const { popupState, generatedMnemonic: words } = await world.wallet.createOrImportWallet({ password: PASSWORD, createWithMnemonic: true });
    expect(words!.split(" ")).toHaveLength(12);
    expect(popupState).toMatchObject({ publicKey: NEW(0, words), hasPrivateKey: false, unlocked: true });
    expect(await world.wallet.receiveAddress()).toBe(NEW(0, words));
    await world.wallet.lockWallet();
    expect((await world.wallet.getPopupState()).publicKey).toBe(NEW(0, words));
    await world.wallet.unlockWallet(PASSWORD);
    await send(world.wallet);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]).toMatchObject({ payload: { sender: NEW(0, words) }, metadata: { tx_format: "xian_account_v2" } });
    expect(isOpening()).toBe(true);
    world.records.set(NEW(0, words), new XianAccount(XianAccount.fromPhrase(words!).masterSeed).record);

    const phone = new World();
    phone.records = world.records;
    await phone.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: words });
    await send(phone.wallet);
    expect(phone.sent[0]!.payload.sender).toBe(NEW(0, words));
    expect(isOpening(phone.sent[0])).toBe(false);
  });

  it("shows, copies and keeps the new address without ever reaching the network", async () => {
    world.down = true;
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    expect(await shown()).toEqual({ publicKey: NEW(0), missingAddress: undefined, list: [["Account 1", NEW(0)]] });
    expect((await world.wallet.getPopupState()).addressUnchecked).toBe(true);
    expect(await world.wallet.receiveAddress()).toBe(NEW(0));
    await world.wallet.addAccount();
    expect(await world.wallet.receiveAddress()).toBe(NEW(1));
    // Locked and opened again without a network, it is the same.
    await world.wallet.lockWallet();
    await world.wallet.unlockWallet(PASSWORD);
    expect(await shown()).toEqual({ publicKey: NEW(1), missingAddress: undefined, list: [["Account 1", NEW(0)], ["Account 2", NEW(1)]] });
    await expect(send(world.wallet)).rejects.toThrow();
    // Somebody paid this address before the network ever heard of it.
    world.down = false;
    world.balances.set(NEW(1), "5");
    expect(await world.wallet.getPopupState()).toMatchObject({ publicKey: NEW(1), addressUnchecked: false });
    await send(world.wallet);
    expect(world.sent[0]!.payload.sender).toBe(NEW(1));
    expect(isOpening(world.sent[0])).toBe(true);
  });

  it("keeps the address without a node, and against one that says something else", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    world.down = true;
    expect(await world.wallet.receiveAddress()).toBe(NEW(0));
    world.down = false;
    world.policy = null;
    const wallet = world.wallet, state = await wallet.getPopupState();
    expect(state).toMatchObject({ publicKey: NEW(0), nodeWarning: ACCOUNT_TEXT.contradiction });
    await expect(send(wallet)).rejects.toThrow(ACCOUNT_TEXT.contradiction);
    expect(world.sent).toEqual([]);
    // The next answer in line with what was learned ends the warning.
    world.policy = { version: 2, transition_chi: 4096, enrollment_open: false };
    expect((await shown()).publicKey).toBe(NEW(0));
    await send(world.wallet);
    expect(world.sent).toHaveLength(1);
  });

  it("follows the network, and tells the sites", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    await connect();
    await world.wallet.saveNetworkPreset(OLD_NETWORK);
    world.events = [];
    expect((await world.wallet.switchNetwork("old")).publicKey).toBe(OLD(0));
    expect(world.events).toContainEqual(["accountsChanged", [[OLD(0)]]]);
    expect(await ask("xian_accounts")).toEqual([OLD(0)]);
    await send(world.wallet);
    expect(world.sent.at(-1)).toMatchObject({ payload: { chain_id: "old-test", sender: OLD(0) }, metadata: { signature: expect.any(String) } });
    // Back again, even while the node is away.
    world.down = true;
    world.events = [];
    expect((await world.wallet.switchNetwork("local-node")).publicKey).toBe(NEW(0));
    expect(world.events).toContainEqual(["accountsChanged", [[NEW(0)]]]);
    // On a network nobody has spoken to yet, the holder sees the new address and sites see none.
    const other = await world.wallet.saveNetworkPreset({ id: "third", name: "Third", chainId: "third-test", rpcUrl: "http://127.0.0.1:8888", makeActive: true });
    expect(other).toMatchObject({ publicKey: NEW(0), missingAddress: undefined, addressUnchecked: true });
    expect(world.events.at(-1)).toEqual(["accountsChanged", [[]]]);
    expect(await ask("xian_accounts")).toEqual([]);
    expect(await ask("xian_requestAccounts")).toMatchObject({ status: "rejected", error: { message: ACCOUNT_TEXT.unmet } });
  });

  it("does not tell sites about an address that stayed the same, whoever looks meanwhile", async () => {
    world.policy = null;
    const wallet = world.wallet;
    await wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    await wallet.getPopupState();
    await connect(wallet);
    await wallet.saveNetworkPreset(OLD_NETWORK);
    world.events = [];
    let answer = () => {};
    world.answers = new Promise((resolve) => { answer = resolve; });
    const change = wallet.switchNetwork("old");
    await vi.waitFor(() => expect(world.state!.publicKey).toBe(NEW(0)));
    const look = wallet.getPopupState();
    setTimeout(answer, 50);
    await Promise.all([look, change]);
    expect(world.events).toEqual([["chainChanged", ["old-test"]]]);
  });

  it("does not take the address of another chain when the node changes", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    world.chain = "other-test"; world.policy = null;
    const wallet = world.wallet;
    expect(await wallet.getPopupState()).toMatchObject({ publicKey: NEW(0), networkStatus: "mismatch" });
    await expect(send(wallet)).rejects.toThrow("runs chain other-test");
    expect(world.sent).toEqual([]);
    await wallet.updateSettings({ expectedChainId: "other-test", rpcUrl: world.state!.rpcUrl });
    expect(await wallet.getPopupState()).toMatchObject({ publicKey: OLD(0), chainId: "other-test" });
    await send(wallet);
    expect(world.sent[0]!.payload).toMatchObject({ chain_id: "other-test", sender: OLD(0) });
  });

  it("is made with one tap, again and again", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    const { popupState, generatedMnemonic } = await world.wallet.addAccount();
    expect([popupState.publicKey, generatedMnemonic]).toEqual([NEW(1), undefined]);
    await world.wallet.addAccount();
    expect((await shown()).list).toEqual([["Account 1", NEW(0)], ["Account 2", NEW(1)], ["Account 3", NEW(2)]]);
    await world.wallet.removeAccount(2);
    expect((await shown()).publicKey).toBe(NEW(0));
    await send(world.wallet);
    expect(world.sent[0]!.payload.sender).toBe(NEW(0));
  });

  it("can't sign messages for sites, and says so before it asks the holder", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    await connect();
    expect(await ask("xian_signMessage", [{ message: "hello" }]))
      .toMatchObject({ status: "rejected", error: { message: "This account can't sign messages for sites yet. Sending works." } });
    expect(world.approvals.size).toBe(0);
  });

  it("has no private key to show, but is in the backup file", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE, expectedChainId: "xian-local-1" });
    await world.wallet.addAccount();
    await expect(world.wallet.revealPrivateKey(PASSWORD)).rejects.toThrow("recovery phrase");
    const file = await world.wallet.exportWallet(FILE_PASSWORD);
    const phone = new World();
    phone.down = true;
    // The file knows the network, so no node is needed to see the address again.
    expect(await phone.wallet.importWalletBackup(file, FILE_PASSWORD)).toMatchObject({ publicKey: NEW(1), missingAddress: undefined });
    phone.down = false;
    await send(phone.wallet);
    expect(phone.sent[0]!.payload.sender).toBe(NEW(1));
  });
});

describe("a wallet that was there before", { timeout: 60_000 }, () => {
  it("gets the new address of its phrase, and keeps the old one for old networks", async () => {
    const old = new World();
    old.policy = null;
    await old.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    // What an earlier version stored.
    const { knownChains: _k, lastChains: _l, phraseIsNew: _p, ...state } = old.state!;
    world.state = { ...state, accounts: state.accounts!.map(({ newAccount: _, ...account }) => account), publicKey: OLD(0), encryptedPrivateKey: state.accounts![0]!.encryptedPrivateKey };
    await world.wallet.unlockWallet(PASSWORD);
    expect(await shown()).toMatchObject({ publicKey: NEW(0), list: [["Account 1", NEW(0)]] });
    await send(world.wallet);
    expect(world.sent[0]!.payload.sender).toBe(NEW(0));
  });

  it("has its new address after the update although no network can be reached", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    const { knownChains: _k, lastChains: _l, phraseIsNew: _p, ...state } = world.state!;
    const phone = new World();
    phone.down = true;
    phone.state = { ...state, accounts: state.accounts!.map(({ newAccount: _, ...account }) => account), publicKey: OLD(0), encryptedPrivateKey: state.accounts![0]!.encryptedPrivateKey };
    expect(await phone.wallet.unlockWallet(PASSWORD)).toMatchObject({ publicKey: NEW(0), addressUnchecked: true });
    expect(await phone.wallet.receiveAddress()).toBe(NEW(0));
    phone.down = false;
    await send(phone.wallet);
    expect(phone.sent[0]!.payload.sender).toBe(NEW(0));
  });

  it("reads backup files of earlier versions", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    const { decryptWalletBackup, encryptWalletBackupPayload } = await import("../src/index");
    const { knownChains: _, ...payload } = await decryptWalletBackup(await world.wallet.exportWallet(FILE_PASSWORD), FILE_PASSWORD);
    const accounts = payload.accounts!.map(({ newAccountNumber: _n, ...account }) => account);
    const file = await encryptWalletBackupPayload({ ...payload, accounts }, FILE_PASSWORD);
    const phone = new World();
    expect((await phone.wallet.importWalletBackup(file, FILE_PASSWORD)).publicKey).toBe(NEW(0));
  });

  it("offers a new account to a key that the network doesn't know, with words to save", async () => {
    world.listed.clear();
    await world.wallet.createOrImportWallet({ password: PASSWORD, privateKey: KEY });
    expect(await shown()).toEqual({ publicKey: undefined, missingAddress: ACCOUNT_TEXT.none, list: [["Account 1", undefined]] });
    expect(await world.wallet.revealPrivateKey(PASSWORD)).toBe(KEY);
    const { popupState, generatedMnemonic: words } = await world.wallet.addAccount();
    expect(popupState).toMatchObject({ publicKey: NEW(0, words), hasRecoveryPhrase: true });
    expect(await world.wallet.revealMnemonic(PASSWORD)).toBe(words);
    await send(world.wallet);
    expect(world.sent[0]!.payload.sender).toBe(NEW(0, words));
    // The key stays, and works where it did.
    await world.wallet.saveNetworkPreset({ ...OLD_NETWORK, makeActive: true });
    expect((await shown()).list).toEqual([["Account 1", ADDRESS], ["Account 2", OLD(0, words)]]);
    expect((await world.wallet.switchAccount(0)).publicKey).toBe(ADDRESS);
  });

  it("changes between the two addresses of a listed account", async () => {
    world.listed = new Set([OLD(0)]);
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE });
    expect(await shown()).toMatchObject({ publicKey: OLD(0), list: [["Account 1", OLD(0)], ["Account 1 (new)", NEW(0)]] });
    expect(await world.wallet.switchAccount(0, NEW(0))).toMatchObject({ publicKey: NEW(0), hasPrivateKey: false });
    await send(world.wallet);
    expect(world.sent[0]!.payload.sender).toBe(NEW(0));
    expect((await world.wallet.switchAccount(0, OLD(0))).publicKey).toBe(OLD(0));
    await expect(send(world.wallet)).rejects.toThrow("needs new keys");
  });
});

describe("a node of another network", { timeout: 60_000 }, () => {
  it("gives no address to sites and copies none, and the wallet says which chain it is", async () => {
    await world.wallet.createOrImportWallet({ password: PASSWORD, mnemonic: PHRASE, expectedChainId: "right-test" });
    expect(await world.wallet.getPopupState()).toMatchObject({ publicKey: NEW(0), addressUnchecked: true, networkStatus: "mismatch" });
    const why = /runs chain xian-local-1, but the network is set to right-test/;
    await expect(world.wallet.receiveAddress()).rejects.toThrow(why);
    expect(await ask("xian_requestAccounts")).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(why) } });
  });
});
