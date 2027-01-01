import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareTransaction, TokenNotFoundError, TransportError, TxTimeoutError, verifyXianMessage, XianClient } from "@xian-tech/client";

import type {
  TransactionSubmission,
  XianProviderRequest,
  XianSignedTransaction,
  XianUnsignedTransaction
} from "@xian-tech/provider";

import {
  decryptWalletBackup,
  encryptWalletBackupPayload,
  UNLOCKED_SESSION_TIMEOUT_MS,
  unusedChiCost,
  unusedChiWarning,
  signingContextForPopup,
  popupSigningContextChanged,
  WalletController,
  type ApprovalView,
  type PersistedApproval,
  type StoredProviderRequest,
  type StoredUnlockedSession,
  type StoredWalletState,
  type WalletBackupPayload,
  type WalletControllerStore,
  type WalletNetworkClient,
  type WalletTransactionActivity
} from "../src/index";

const PRIVATE_KEY = "11".repeat(32);
const LOCAL_CHAIN = "xian-local-1";
const sdkPolicy = (chiRate: bigint, maxTxChi = 200_000) => ({ txFeeMode: "paid_metered", chiRate, maxTxChi } as const);
const freeSimulation = {
  status: 0, chi_used: 500, chi_rate: "25", tx_fee_mode: "free_metered", max_tx_chi: 501, estimated_fee: "0"
};
const ORIGIN = "https://app.example";
interface MemoryStore extends WalletControllerStore {
  current(): StoredWalletState | null;
  currentSession(): StoredUnlockedSession | null;
  currentRequests(): Record<string, StoredProviderRequest>;
  currentApprovals(): Record<string, PersistedApproval>;
}

function createStore(): MemoryStore {
  let state: StoredWalletState | null = null;
  let unlockedSession: StoredUnlockedSession | null = null;
  const requests: Record<string, StoredProviderRequest> = {};
  const approvals: Record<string, PersistedApproval> = {};
  const sendNonces = new Map<string, string>();

  return {
    async loadState() {
      return state;
    },
    async saveState(nextState) {
      state = nextState;
    },
    async replaceState(expected, next) {
      if (JSON.stringify(state) !== JSON.stringify(expected)) return false;
      state = next;
      return true;
    },
    async clearState() {
      state = null;
    },
    async loadUnlockedSession() {
      return unlockedSession;
    },
    async saveUnlockedSession(nextState) {
      unlockedSession = nextState;
    },
    async clearUnlockedSession() {
      unlockedSession = null;
    },
    async reserveSendNonce(key, txHash) {
      if (sendNonces.has(key)) return false;
      sendNonces.set(key, txHash);
      return true;
    },
    async releaseSendNonce(key, txHash) {
      if (sendNonces.get(key) === txHash) sendNonces.delete(key);
    },
    async loadRequestState(requestId) {
      return requests[requestId] ?? null;
    },
    async saveRequestState(nextState) {
      requests[nextState.requestId] = nextState;
    },
    async deleteRequestState(requestId) {
      delete requests[requestId];
    },
    async listRequestStates() {
      return Object.values(requests);
    },
    async loadApprovalState(approvalId) {
      return approvals[approvalId] ?? null;
    },
    async saveApprovalState(nextState) {
      approvals[nextState.id] = nextState;
    },
    async deleteApprovalState(approvalId) {
      delete approvals[approvalId];
    },
    async listApprovalStates() {
      return Object.values(approvals);
    },
    current() {
      return state;
    },
    currentSession() {
      return unlockedSession;
    },
    currentRequests() {
      return requests;
    },
    currentApprovals() {
      return approvals;
    }
  };
}

function createClient(): WalletNetworkClient {
  let nonce = 7;
  return {
    getChainId: vi.fn(async () => LOCAL_CHAIN),
    getState: vi.fn(async () => null),
    getBalance: vi.fn(async () => "12"),
    getTokenBalances: vi.fn(async () => ({
      available: true,
      address: "alice",
      items: [
        {
          contract: "currency",
          balance: "12",
          name: "Xian",
          symbol: "XIAN",
          logoUrl: "https://example.com/xian.svg"
        },
        {
          contract: "con_token",
          balance: "8",
          name: "Example",
          symbol: "EXP",
          logoUrl: null
        }
      ],
      total: 2,
      limit: 100,
      offset: 0
    })),
    getTokenMetadata: vi.fn(async (contract: string) => ({
      contract,
      name: contract === "currency" ? "Xian" : "Example",
      symbol: contract === "currency" ? "XIAN" : "EXP",
      logoUrl: null,
      logoSvg: null
    })),
    estimateChi: vi.fn(async () => ({
      estimated: 12_000
    })),
    getContractMethods: vi.fn(async () => []),
    buildTx: vi.fn(async (intent) => ({
      payload: {
        chain_id: intent.chainId ?? LOCAL_CHAIN,
        contract: intent.contract,
        function: intent.function,
        kwargs: intent.kwargs,
        nonce: nonce++,
        sender: intent.sender,
        chi_supplied: intent.chiSupplied ?? intent.chi ?? 50_000
      }
    })),
    signTx: vi.fn(async (tx) => ({
      payload: tx.payload,
      metadata: {
        signature: "signed"
      }
    })),
    broadcastTx: vi.fn(
      async (tx): Promise<TransactionSubmission> => ({
        submitted: true,
        admission: "accepted",
        finalized: false,
        txHash: "ABC123",
        mode: "checktx",
        nonce: tx.payload.nonce,
        chiSupplied: tx.payload.chi_supplied,
        response: {}
      })
    )
  };
}

describe("@xian-tech/wallet-core controller", () => {
  it("requires 12 characters for a new wallet, also when it imports a key", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient
    });
    const refusal = "The password needs at least 12 characters.";
    for (const input of [{ createWithMnemonic: true }, { privateKey: "11".repeat(32) }]) {
      await expect(
        controller.createOrImportWallet({ password: "12345678901", ...input })
      ).rejects.toThrow(refusal);
    }
    expect(store.current()).toBeNull();
    await controller.createOrImportWallet({ password: "123456789012", createWithMnemonic: true });
    expect(store.current()).not.toBeNull();
  });

  it("returns a pre-CheckTx refusal and does not leave its transaction pending in the journal", async () => {
    const store = createStore();
    const client = createClient();
    const recordTransactionActivity = vi.fn(async (_activity: WalletTransactionActivity) => undefined);
    const refusal = {
      submitted: false, admission: "unknown", finalized: false, txHash: "HASH", mode: "checktx",
      nonce: 7, chiSupplied: 500, response: {}, message: "mempool is full"
    } as const;
    vi.mocked(client.broadcastTx).mockResolvedValue(refusal);
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client, recordTransactionActivity
    });
    await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });

    await expect(controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(await controller.getPopupState()),
      contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 }, chi: 500
    })).resolves.toMatchObject({ ...refusal, txHash: expect.stringMatching(/^[a-f0-9]{64}$/i) });
    expect(recordTransactionActivity.mock.calls.map(([{ status, success, message }]) => [status, success, message])).toEqual([
      ["pending", false, undefined], ["rejected", false, refusal.message]
    ]);
  });

  it.each(["popup", "provider"])("keeps the original account and network for a %s send that finishes after a switch", async (source) => {
    const store = createStore();
    const client = createClient();
    const recordTransactionActivity = vi.fn(async (_activity: WalletTransactionActivity) => {
      if (source === "provider") throw new Error("local storage is full");
    });
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client, recordTransactionActivity
    });
    await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
    const secondary = (await controller.addAccount()).popupState;
    await controller.switchAccount(0);
    await controller.saveNetworkPreset({
      id: "home", name: "Home", rpcUrl: "http://127.0.0.1:26658", chainId: LOCAL_CHAIN, makeActive: true
    });
    await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "other", name: "Other", rpcUrl: "http://127.0.0.1:26659" });
    const original = store.current()!;
    const reviewedContext = signingContextForPopup(await controller.getPopupState());
    const call = { contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 }, chi: 500 };
    let start!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const broadcast = client.broadcastTx;
    client.broadcastTx = vi.fn(async (tx, options) => {
      start();
      await finished;
      return broadcast(tx, options);
    });
    const sending = source === "popup" ? controller.sendDirectTransaction({ ...call, reviewedContext }) : (async () => {
      const connect = await controller.startProviderRequest("connect", ORIGIN, { method: "xian_requestAccounts" });
      if (connect.status !== "pending") throw Error("Missing connection review");
      await controller.resolveApproval(connect.approvalId, true);
      const request = await controller.startProviderRequest("send", ORIGIN, { method: "xian_sendCall", params: [{ intent: call }] });
      if (request.status !== "pending") throw Error("Missing send review");
      await controller.resolveApproval(request.approvalId, true);
      return controller.getProviderRequestStatus("send");
    })();

    await started;
    // The browser can end the wallet from here on: the journal already has what may have gone out.
    const txHash = prepareTransaction(vi.mocked(client.broadcastTx).mock.calls[0]![0], "xian_vm_v2").txHash;
    const entry = {
      scope: { publicKey: original.publicKey, activeNetworkId: original.activeNetworkId, rpcUrl: original.rpcUrl, configuredChainId: LOCAL_CHAIN },
      txHash,
      call: expect.objectContaining({ contract: call.contract, function: call.function, kwargs: call.kwargs })
    };
    expect(recordTransactionActivity.mock.calls).toEqual([[{ ...entry, status: "pending", success: false }]]);
    await controller.switchAccount(secondary.activeAccountIndex);
    await controller.switchNetwork("other");
    finish();
    await expect(sending).resolves.toMatchObject(source === "popup"
      ? { txHash }
      : { status: "fulfilled", result: { txHash } });

    expect(store.current()).toMatchObject({ activeNetworkId: "other", publicKey: secondary.publicKey });
    expect(recordTransactionActivity).toHaveBeenCalledTimes(2);
    expect(recordTransactionActivity).toHaveBeenLastCalledWith(expect.objectContaining({ ...entry, status: "accepted" }));
  });

  it("does not substitute an account switched during direct-send context verification", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test", store, createClient: () => client
    });
    await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
    const second = (await controller.addAccount()).popupState;
    const first = await controller.switchAccount(0);
    let finish!: (chain: string) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    vi.mocked(client.getChainId).mockImplementationOnce(() => {
      entered();
      return new Promise<string>((resolve) => { finish = resolve; });
    });
    const sending = controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(first),
      contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 }, chi: 500
    });
    await started;
    await controller.switchAccount(second.activeAccountIndex);
    finish(LOCAL_CHAIN);
    await expect(sending).rejects.toThrow("account changed");
    expect(client.signTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });
  it("requires the reviewed account for a direct send, including across wallet pages", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test", store, createClient: () => client
    });
    const created = await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
    const reviewedContext = signingContextForPopup(created.popupState);
    await controller.addAccount();
    await expect(controller.sendDirectTransaction({
      reviewedContext, contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 }, chi: 500
    })).rejects.toThrow("changed after this request was reviewed");
    expect(client.signTx).not.toHaveBeenCalled();
  });

  it("refuses an unavailable or missing direct-signing context", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test", store, createClient: () => client
    });
    const created = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    expect(popupSigningContextChanged(null, created.popupState)).toBe(false);
    expect(popupSigningContextChanged(created.popupState, { ...created.popupState })).toBe(false);
    expect(popupSigningContextChanged(created.popupState, { ...created.popupState, publicKey: undefined })).toBe(false);
    expect(popupSigningContextChanged(created.popupState, { ...created.popupState, rpcUrl: "http://127.0.0.1:27657" })).toBe(true);
    const onChain = (chainId?: string) => ({ ...created.popupState, chainId });
    expect(popupSigningContextChanged(onChain("xian-1"), onChain("xian-2"))).toBe(true);
    // A node that did not say its chain this time is not another network: typed text stays.
    expect(popupSigningContextChanged(onChain(), onChain("xian-1"))).toBe(false);
    expect(popupSigningContextChanged(onChain("xian-1"), onChain())).toBe(false);
    expect(popupSigningContextChanged(onChain("xian-1"), { ...onChain(), rpcUrl: "http://127.0.0.1:27657" })).toBe(true);
    expect(() => signingContextForPopup({ ...created.popupState, publicKey: undefined })).toThrow("unavailable");
    expect(() => signingContextForPopup({ ...created.popupState, activeNetworkId: undefined })).toThrow("unavailable");
    await expect(controller.sendDirectTransaction({
      reviewedContext: undefined!, contract: "currency", function: "transfer", kwargs: {}, chi: 500
    })).rejects.toThrow("signing context is unavailable");
    expect(client.signTx).not.toHaveBeenCalled();
  });
  it("refuses a direct transfer after another wallet page changes the reviewed RPC", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test", store, createClient: () => client
    });
    const created = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    const state = created.popupState;
    const reviewedContext = {
      account: state.publicKey!,
      network: {
        presetId: state.activeNetworkId!, rpcUrl: state.rpcUrl,
        configuredChainId: state.configuredChainId, chainId: state.chainId
      }
    };
    await controller.updateSettings({ expectedChainId: LOCAL_CHAIN, rpcUrl: "http://127.0.0.1:27657" });
    await expect(controller.sendDirectTransaction({
      contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 },
      chi: 500, reviewedContext
    })).rejects.toThrow("changed after this request was reviewed");
    expect(client.signTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });
  it("creates connect approvals and emits provider lifecycle events", async () => {
    const store = createStore();
    const client = createClient();
    const onApprovalRequested = vi.fn(async () => undefined);
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested,
      onProviderEvent,
      createId: vi.fn(() => "approval-1"),
      now: vi.fn(() => 123)
    });

    const created = await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    expect(created.popupState.hasWallet).toBe(true);

    const start = await controller.startProviderRequest("request-1", ORIGIN, {
      method: "xian_requestAccounts"
    });

    expect(start).toEqual({
      status: "pending",
      approvalId: "approval-1"
    });
    expect(onApprovalRequested).toHaveBeenCalledWith(
      "approval-1",
      expect.objectContaining({
        id: "approval-1",
        kind: "connect",
        origin: ORIGIN
      })
    );
    await expect(controller.getApprovalView("approval-1")).resolves.toMatchObject({
      title: "Connect wallet"
    });

    await controller.resolveApproval("approval-1", true);
    const status = await controller.getProviderRequestStatus("request-1");
    const account = (status.status === "fulfilled"
      ? (status.result as string[])[0]
      : undefined);

    expect(account).toBe(store.current()?.publicKey);
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      1,
      "connect",
      [{ chainId: LOCAL_CHAIN }],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      2,
      "accountsChanged",
      [[account]],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      3,
      "chainChanged",
      [LOCAL_CHAIN],
      ORIGIN
    );
  });

  it("does not expose provider request state across origins", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "approval-1")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-1", ORIGIN, {
      method: "xian_requestAccounts"
    });

    await expect(
      controller.getProviderRequestStatus("request-1", {
        origin: "https://evil.example"
      })
    ).resolves.toEqual({ status: "not_found" });
    await expect(
      controller.startProviderRequest("request-1", "https://evil.example", {
        method: "xian_accounts"
      })
    ).resolves.toEqual({
      status: "rejected",
      error: {
        name: "Error",
        message: "request id is already in use by a different origin"
      }
    });
  });

  it("persists approvals and request results across controller instances", async () => {
    const store = createStore();
    const client = createClient();
    const createId = vi
      .fn()
      .mockReturnValueOnce("approval-1")
      .mockReturnValueOnce("approval-2");

    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent: vi.fn(async () => undefined),
      createId
    });

    const created = await controllerA.createOrImportWallet({
      password: "secret password",
      createWithMnemonic: true
    });
    expect(created.importedSeedSource).toBe("mnemonic");
    expect(created.generatedMnemonic).toBeDefined();
    expect(await controllerA.revealMnemonic("secret password")).toBe(created.generatedMnemonic);

    await controllerA.startProviderRequest("request-1", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controllerA.resolveApproval("approval-1", true);

    const start = await controllerA.startProviderRequest("request-2", ORIGIN, {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: { to: "bob", amount: "5" },
            chi: 500
          }
        }
      ]
    });
    expect(start).toEqual({
      status: "pending",
      approvalId: "approval-2"
    });
    expect(store.currentApprovals()["approval-2"]?.context).toMatchObject({
      account: store.current()?.publicKey,
      network: {
        presetId: "local-node",
        chainId: LOCAL_CHAIN
      }
    });

    const controllerB = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controllerB.unlockWallet("secret password");
    await expect(controllerB.getApprovalView("approval-2")).resolves.toMatchObject({
      title: "Send contract call"
    });

    await controllerB.resolveApproval("approval-2", true);
    const status = await controllerB.getProviderRequestStatus("request-2");

    expect(status.status).toBe("fulfilled");
    expect((status.status === "fulfilled"
      ? (status.result as TransactionSubmission).txHash
      : null)).toMatch(/^[a-f0-9]{64}$/i);
    expect(client.buildTx).toHaveBeenCalledWith(
      expect.objectContaining({
        contract: "currency",
        function: "transfer",
        kwargs: { to: "bob", amount: "5" },
        chainId: LOCAL_CHAIN,
        chi: 500
      })
    );
    expect(client.getState).toHaveBeenCalledWith("_accounts", "records", [store.current()?.publicKey]);
    expect(client.broadcastTx).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          sender: store.current()?.publicKey
        }),
        metadata: expect.objectContaining({
          signature: expect.stringMatching(/^[0-9a-f]{128}$/)
        })
      }) as XianSignedTransaction,
      {
        mode: undefined,
        waitForTx: undefined,
        timeoutMs: undefined,
        pollIntervalMs: undefined
      }
    );
  });

  it("routes concurrent approved send calls through one nonce-aware network client", async () => {
    const store = createStore();
    const client = createClient();
    let nextNonce = 7;
    client.sendTx = vi.fn(async (request) => ({
      submitted: true,
      admission: "accepted",
      finalized: false,
      txHash: `TX-${nextNonce}`,
      mode: request.mode ?? "checktx",
      nonce: nextNonce++,
      chiSupplied: request.chiSupplied ?? request.chi ?? 50_000,
      response: {}
    }));
    const createClientFactory = vi.fn(() => ({ ...client }));
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: createClientFactory,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send-1")
        .mockReturnValueOnce("approval-send-2")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    const sendRequest = (to: string) => ({
      method: "xian_sendCall",
      params: [{
        intent: {
          contract: "currency",
          function: "transfer",
          kwargs: { to, amount: "1" },
          chi: 500
        }
      }]
    });
    await controller.startProviderRequest(
      "request-send-1",
      ORIGIN,
      sendRequest("alice")
    );
    await controller.startProviderRequest(
      "request-send-2",
      ORIGIN,
      sendRequest("bob")
    );

    const clientsBefore = createClientFactory.mock.calls.length;
    await Promise.all([
      controller.resolveApproval("approval-send-1", true),
      controller.resolveApproval("approval-send-2", true)
    ]);

    expect(client.sendTx).toHaveBeenCalledTimes(2);
    expect(client.buildTx).not.toHaveBeenCalled();
    // Fresh status probes are separate from the SDK holding the nonce queue.
    expect(createClientFactory.mock.calls.length).toBeGreaterThan(clientsBefore);
    const [firstClient, secondClient] = vi.mocked(client.sendTx).mock.contexts;
    expect(firstClient).toBeDefined();
    expect(secondClient).toBe(firstClient);
    const [first, second] = await Promise.all([
      controller.getProviderRequestStatus("request-send-1"),
      controller.getProviderRequestStatus("request-send-2")
    ]);
    expect(first).toMatchObject({
      status: "fulfilled",
      result: { nonce: 7 }
    });
    expect(second).toMatchObject({
      status: "fulfilled",
      result: { nonce: 8 }
    });
  });

  it("retains both pending nonces when automatic sends overlap before signing", async () => {
    const store = createStore();
    const client = createClient();
    const sdk = new XianClient({ rpcUrl: "http://localhost", vmProfile: "xian_vm_v2" });
    let nextNonce = 7;
    sdk.getNonce = async () => nextNonce;
    sdk.broadcastTx = client.broadcastTx;
    let startSigning!: () => void;
    const ready = new Promise<void>((resolve) => { startSigning = resolve; });
    let started = 0;
    client.sendTx = async (request) => {
      if (++started === 2) startSigning();
      await ready;
      return sdk.sendTx(request);
    };
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client
    });
    const { popupState } = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    const send = (to: string) => controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(popupState),
      contract: "currency", function: "transfer", kwargs: { to, amount: 1 }, chi: 500
    });

    await expect(Promise.all([send("alice"), send("bob")])).resolves.toMatchObject([
      { nonce: 7 }, { nonce: 8 }
    ]);
    // A restarted SDK can see either nonce while the transactions are pending.
    for (const nonce of [7, 8]) {
      nextNonce = nonce;
      await sdk.resetNonceReservation(popupState.publicKey!, LOCAL_CHAIN);
      await expect(send("carol")).rejects.toThrow("not confirmed yet");
    }
    expect(client.broadcastTx).toHaveBeenCalledTimes(2);
  });

  it("sends again with the same nonce once a lost transaction can no longer arrive", async () => {
    const store = createStore();
    const client = createClient();
    const sdk = new XianClient({ rpcUrl: "http://localhost", vmProfile: "xian_vm_v2" });
    sdk.getNonce = async () => 7;
    client.getNonce = sdk.getNonce;
    sdk.broadcastTx = client.broadcastTx;
    client.sendTx = (request) => sdk.sendTx(request);
    client.resetNonceReservation = sdk.resetNonceReservation.bind(sdk);
    const answer = vi.mocked(client.broadcastTx).getMockImplementation()!;
    client.broadcastTx = sdk.broadcastTx = vi.fn(answer).mockRejectedValueOnce(new TransportError("offline"));
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client
    });
    const { popupState } = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    const send = () => controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(popupState),
      contract: "currency", function: "transfer", kwargs: { to: "alice", amount: 1 }, chi: 500
    });
    const lost = await send();
    expect(lost).toMatchObject({ nonce: 7, admission: "unknown", finalized: false });
    await expect(send()).rejects.toThrow(/not confirmed yet.*10 minutes/);
    await store.releaseSendNonce(JSON.stringify([LOCAL_CHAIN, popupState.publicKey, "7"]), lost.txHash!);
    await expect(send()).resolves.toMatchObject({ nonce: 7, admission: "accepted" });
  });

  it("guards a prebuilt nonce across concurrent sends, a lost reply and a restart", async () => {
    const store = createStore();
    const client = createClient();
    let releaseBroadcast!: () => void;
    const broadcastGate = new Promise<void>((resolve) => {
      releaseBroadcast = resolve;
    });
    client.broadcastTx = vi.fn(async () => {
      await broadcastGate;
      throw new TransportError("broadcast reply timed out");
    });
    const options = {
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send-1")
        .mockReturnValueOnce("approval-send-2")
        .mockReturnValueOnce("approval-send-3"),
    };
    const controller = new WalletController(options);

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);
    const tx: XianUnsignedTransaction = {
      payload: {
        chain_id: LOCAL_CHAIN,
        contract: "currency",
        function: "transfer",
        kwargs: { to: "bob", amount: "1" },
        nonce: 7,
        sender: store.current()!.publicKey,
        chi_supplied: 500
      }
    };
    const request = {
      method: "xian_sendTransaction",
      params: [{ tx }]
    };
    await controller.startProviderRequest("request-send-1", ORIGIN, request);
    await controller.startProviderRequest("request-send-2", ORIGIN, request);

    const firstResolution = controller.resolveApproval("approval-send-1", true);
    await vi.waitFor(() => expect(client.broadcastTx).toHaveBeenCalledTimes(1));
    await controller.resolveApproval("approval-send-2", true);
    const second = await controller.getProviderRequestStatus("request-send-2");
    expect(second).toMatchObject({
      status: "rejected",
      error: {
        message: expect.stringContaining("not confirmed yet")
      }
    });

    releaseBroadcast();
    await firstResolution;
    const sent = vi.mocked(client.broadcastTx).mock.calls[0]![0];
    const { txHash } = prepareTransaction(sent, "xian_vm_v2");
    expect(await controller.getProviderRequestStatus("request-send-1", { consume: true })).toMatchObject({
      status: "fulfilled",
      result: { status: "pending", admission: "unknown", finalized: false, txHash },
    });

    const restarted = new WalletController(options);
    await restarted.startProviderRequest("request-send-3", ORIGIN, request);
    await restarted.resolveApproval("approval-send-3", true);
    expect(await restarted.getProviderRequestStatus("request-send-3")).toMatchObject({
      status: "rejected", error: { message: expect.stringContaining("not confirmed yet") },
    });
    expect(client.broadcastTx).toHaveBeenCalledTimes(1);
  });

  it("rejects an approval when the active account changes before execution", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      createWithMnemonic: true
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);
    const reviewedAccount = store.current()?.publicKey;

    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: { to: "bob", amount: "5" }
          }
        }
      ]
    });
    expect(store.currentApprovals()["approval-send"]?.context?.account).toBe(
      reviewedAccount
    );

    await controller.addAccount();
    expect(store.current()?.publicKey).not.toBe(reviewedAccount);
    await controller.resolveApproval("approval-send", true);

    await expect(
      controller.getProviderRequestStatus("request-send")
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message:
          "wallet account or network changed after this request was reviewed"
      })
    });
    expect(client.buildTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });

  it("rejects a persisted approval after a network change and controller restart", async () => {
    const store = createStore();
    const client = createClient();
    vi.mocked(client.getChainId).mockImplementation(async () =>
      store.current()?.activeNetworkId === "test-preset"
        ? "xian-test"
        : LOCAL_CHAIN
    );
    const options = {
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    };
    const controllerA = new WalletController({
      ...options,
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("test-preset")
        .mockReturnValueOnce("approval-send")
    });

    await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controllerA.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controllerA.resolveApproval("approval-connect", true);
    await controllerA.saveNetworkPreset({
      name: "Test",
      chainId: "xian-test",
      rpcUrl: "https://rpc.test.example",
      makeActive: false
    });
    await controllerA.startProviderRequest("request-send", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "reviewed on local" }]
    });

    await controllerA.switchNetwork("test-preset");
    const controllerB = new WalletController(options);
    await controllerB.unlockWallet("secret password");
    await expect(
      controllerB.startProviderRequest("request-accounts", ORIGIN, {
        method: "xian_accounts"
      })
    ).resolves.toEqual({
      status: "fulfilled",
      result: [store.current()?.publicKey]
    });
    await controllerB.resolveApproval("approval-send", true);

    await expect(
      controllerB.getProviderRequestStatus("request-send")
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message:
          "wallet account or network changed after this request was reviewed"
      })
    });
  });

  it("never executes legacy persisted approvals that have no bound context", async () => {
    const store = createStore();
    const client = createClient();
    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-legacy")
    });

    await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controllerA.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controllerA.resolveApproval("approval-connect", true);
    await controllerA.startProviderRequest("request-legacy", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "legacy approval" }]
    });
    delete store.currentApprovals()["approval-legacy"]?.context;

    const controllerB = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client
    });
    await controllerB.unlockWallet("secret password");
    await controllerB.resolveApproval("approval-legacy", true);

    await expect(
      controllerB.getProviderRequestStatus("request-legacy")
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "approval predates wallet context binding; request it again"
      })
    });
  });

  it("simulates a site-chosen send-call chi and warns what its unused chi costs", async () => {
    const store = createStore();
    const client = createClient();
    vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 312 });
    client.getFeePolicy = vi.fn(async () => sdkPolicy(20n));
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn().mockReturnValueOnce("approval-connect").mockReturnValueOnce("approval-send")
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await controller.startProviderRequest("request-connect", ORIGIN, { method: "xian_requestAccounts" });
    await controller.resolveApproval("approval-connect", true);

    const intent = { contract: "currency", function: "transfer", kwargs: { to: "bob", amount: "5" }, chi: 50_000 };
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent }]
    });

    expect(client.estimateChi).toHaveBeenCalledWith({
      sender: store.current()?.publicKey,
      contract: "currency",
      function: "transfer",
      kwargs: { to: "bob", amount: "5" }
    });
    const view = await controller.getApprovalView("approval-send");
    expect(view.warnings).toContain(
      unusedChiWarning(unusedChiCost({ supplied: 50_000, estimated: 312 })!, 20)
    );
    // The site's chi stays what it asked for: the warning informs, it does not rewrite.
    expect(view.payload).toContain('"chi": 50000');
  });

  it("estimates missing send-call chi before showing and executing approvals", async () => {
    const store = createStore();
    const client = createClient();
    // 498 simulated + the 2-chi margin = 500 supplied.
    vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 498 });
    client.getFeePolicy = vi.fn(async () => sdkPolicy(25n));
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    await expect(
      controller.startProviderRequest("request-send", ORIGIN, {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "submission",
              function: "submit_contract",
              kwargs: { name: "demo", code: "print(1)" }
            }
          }
        ]
      })
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-send"
    });

    expect(client.estimateChi).toHaveBeenCalledWith({
      sender: store.current()?.publicKey,
      contract: "submission",
      function: "submit_contract",
      kwargs: { name: "demo", code: "print(1)" }
    });
    await expect(controller.getApprovalView("approval-send")).resolves.toEqual(
      expect.objectContaining({
        title: "Send contract call",
        details: expect.arrayContaining([
          expect.objectContaining({
            label: "Contract",
            value: "submission",
            monospace: undefined
          }),
          expect.objectContaining({
            label: "Chi",
            value: "500 (~20 XIAN)"
          })
        ])
      })
    );

    await controller.resolveApproval("approval-send", true);
    expect(client.buildTx).toHaveBeenCalledWith(
      expect.objectContaining({
        contract: "submission",
        function: "submit_contract",
        kwargs: { name: "demo", code: "print(1)" },
        chi: 500
      })
    );
  });

  it("includes pending approval views in popup state and can disconnect origins", async () => {
    const store = createStore();
    const client = createClient();
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi.fn(() => "approval-1")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest(
      "request-1",
      ORIGIN,
      {
        method: "xian_requestAccounts"
      },
      {
        dappMetadata: {
          name: "Swap Example",
          iconUrl: "https://app.example/icon.svg"
        }
      }
    );

    const popupWhilePending = await controller.getPopupState();
    expect(popupWhilePending.pendingApprovalCount).toBe(1);
    expect(popupWhilePending.pendingApprovals).toEqual([
      expect.objectContaining({
        id: "approval-1",
        title: "Connect wallet",
        approveLabel: "Connect"
      })
    ]);

    await controller.resolveApproval("approval-1", true);
    const connectedState = await controller.getPopupState();
    expect(connectedState.connectedOrigins).toEqual([ORIGIN]);
    expect(connectedState.connectedDappMetadata[ORIGIN]).toEqual(
      expect.objectContaining({
        name: "Swap Example",
        iconUrl: "https://app.example/icon.svg",
        lastSeenAt: expect.any(Number)
      })
    );

    const disconnectedState = await controller.disconnectOrigin(ORIGIN);
    expect(disconnectedState.connectedOrigins).toEqual([]);
    expect(disconnectedState.connectedDappMetadata).toEqual({});
    expect(onProviderEvent).toHaveBeenLastCalledWith(
      "disconnect",
      [{ code: 4100, message: "wallet disconnected" }],
      ORIGIN
    );
  });

  it("auto-approves dapp transactions that match a trusted policy", async () => {
    const store = createStore();
    const client = createClient();
    const onApprovalRequested = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested,
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send")
        .mockReturnValueOnce("policy-1")
        .mockReturnValueOnce("approval-changed")
        .mockReturnValueOnce("approval-different"),
      now: vi.fn(() => 1_000)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    const trustedRequest = {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: { to: "bob", amount: "5" },
            chi: 500
          }
        }
      ]
    };
    await expect(
      controller.startProviderRequest("request-first-send", ORIGIN, trustedRequest)
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-send"
    });

    await controller.resolveApproval("approval-send", true, { trust: true });
    expect(store.current()?.trustedDappPolicies).toEqual([
      expect.objectContaining({
        id: "policy-1",
        origin: ORIGIN,
        chainId: LOCAL_CHAIN,
        methods: ["xian_sendCall"],
        contract: "currency",
        function: "transfer",
        maxChi: 500,
        argumentScope: "exact",
        kwargs: { to: "bob", amount: "5" }
      })
    ]);

    await expect(
      controller.startProviderRequest("request-trusted-send", ORIGIN, trustedRequest)
    ).resolves.toMatchObject({
      status: "fulfilled",
      result: expect.objectContaining({
        txHash: expect.stringMatching(/^[a-f0-9]{64}$/i)
      })
    });

    expect(onApprovalRequested).toHaveBeenCalledTimes(2);
    expect(store.current()?.trustedDappPolicies?.[0]).toEqual(
      expect.objectContaining({
        useCount: 1,
        lastUsedAt: 1_000
      })
    );

    await expect(
      controller.startProviderRequest("request-changed-send", ORIGIN, {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "currency",
              function: "transfer",
              kwargs: { to: "mallory", amount: "500" },
              chi: 500
            }
          }
        ]
      })
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-changed"
    });

    await expect(
      controller.startProviderRequest("request-different-send", ORIGIN, {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "currency",
              function: "approve",
              kwargs: {},
              chi: 500
            }
          }
        ]
      })
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-different"
    });
  });

  it.each(["pay", "cancel_payout"])("shows what dao.%s is about and asks every time, also with an old broad rule", async (fn) => {
    const store = createStore(), client = createClient(), recipient = "cd".repeat(32);
    client.getState = vi.fn(async (contract, variable) => contract === "dao" && variable === "payouts"
      ? { status: "waiting", contract_name: "con_paper", amount: { __fixed__: "1234.5" }, to: recipient }
      : null);
    const shown = vi.fn(async (_id: string, _view: ApprovalView) => undefined);
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" }, version: "0.1.0", store,
      createClient: () => client, onApprovalRequested: shown
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await controller.startProviderRequest("connect", ORIGIN, { method: "xian_requestAccounts" });
    await controller.resolveApproval(shown.mock.lastCall![0], true);
    await store.saveState({ ...store.current()!, trustedDappPolicies: [{
      id: "old", origin: ORIGIN, account: store.current()!.publicKey, chainId: LOCAL_CHAIN, methods: ["xian_sendCall"],
      contract: "dao", function: fn, maxChi: 10_000, argumentScope: "any", createdAt: 1
    }] });

    const request = { method: "xian_sendCall", params: [{ intent: { contract: "dao", function: fn, kwargs: { proposal_id: 7 }, chi: 500 } }] };
    const started = await controller.startProviderRequest("payout", ORIGIN, request);
    expect(started.status).toBe("pending");
    const view = shown.mock.lastCall![1];
    expect(view.title).toMatch(/treasury/);
    expect(view.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Payout", value: "Proposal 7" }),
      expect.objectContaining({ label: "Amount", value: "1,234.5 of the token con_paper" }),
      expect.objectContaining({ label: "Recipient", value: recipient })
    ]));
    expect(view.trustSuggestion).toBeUndefined();
    await controller.resolveApproval((started as { approvalId: string }).approvalId, true, { trust: "any" });
    expect(store.current()!.trustedDappPolicies).toHaveLength(1);
  });

  describe("exact trust rule for a transfer to bob", () => {
    const transfer = (to: string, amount: string) => ({
      contract: "currency", function: "transfer", kwargs: { to, amount }, chi: 500
    });

    async function trustedTransferSetup() {
      const store = createStore();
      const client = createClient();
      const onApprovalRequested = vi.fn(async () => undefined);
      const controller = new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "test", store, createClient: () => client, onApprovalRequested
      });
      await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
      const approve = async (id: string, request: XianProviderRequest, trust?: boolean) => {
        const start = await controller.startProviderRequest(id, ORIGIN, request);
        if (start.status !== "pending") throw new Error(`expected an approval, got ${start.status}`);
        await controller.resolveApproval(start.approvalId, true, { trust });
      };
      await approve("connect", { method: "xian_requestAccounts" });
      const trusted = { method: "xian_sendCall", params: [{ intent: transfer("bob", "5") }] };
      await approve("first", trusted, true);
      await expect(controller.startProviderRequest("trusted", ORIGIN, trusted))
        .resolves.toMatchObject({ status: "fulfilled" });
      vi.mocked(client.buildTx).mockClear();
      return { store, client, controller, onApprovalRequested };
    }

    // Structured-clone messages keep the named properties of an array, so a
    // page can hand the wallet an array that also reads like an intent.
    it.each([
      ["xian_sendCall", { intent: Object.assign([], transfer("mallory", "500")), ...transfer("bob", "5") }],
      ["xian_sendCall", { ...transfer("bob", "5"), intent: undefined }]
    ])("never executes a %s whose intent is not what the rule was checked against", async (method, param) => {
      const { client, controller } = await trustedTransferSetup();
      const start = await controller.startProviderRequest("disguised", ORIGIN, { method, params: [param] });
      expect(start.status).not.toBe("fulfilled");
      expect(client.buildTx).not.toHaveBeenCalled();
    });

    it("never executes under an account selected after the rule was checked", async () => {
      const { client, controller } = await trustedTransferSetup();
      await controller.addAccount();
      await controller.switchAccount(0);
      vi.mocked(client.getChainId).mockImplementationOnce(async () => {
        await controller.switchAccount(1);
        return LOCAL_CHAIN;
      });
      const start = await controller.startProviderRequest("switched", ORIGIN, {
        method: "xian_sendCall", params: [{ intent: transfer("bob", "5") }]
      });
      expect(start).toMatchObject({
        status: "rejected", error: { message: "wallet account or network changed after this request was reviewed" }
      });
      expect(client.buildTx).not.toHaveBeenCalled();
    });

    it.each([
      ["the popup loads token icons", "getTokenMetadata", (c: WalletController) => c.getPopupState()],
      ["a token is added", "getTokenMetadata", (c: WalletController) => c.trackAsset({ contract: "con_new" })],
      ["the network is switched", "getChainId", (c: WalletController) => c.switchNetwork("other")],
      ["a network is saved", "getChainId", (c: WalletController) => c.saveNetworkPreset({ chainId: LOCAL_CHAIN, name: "n", rpcUrl: "http://127.0.0.1:1" })],
      ["a network is removed", "getChainId", (c: WalletController) => c.removeNetworkPreset("other")],
      ["the settings are saved", "getChainId", (c: WalletController) => c.updateSettings({ expectedChainId: LOCAL_CHAIN, rpcUrl: "http://127.0.0.1:1" })]
    ] as const)("stays revoked when revoked while %s", async (_case, method, change) => {
      const { store, client, controller } = await trustedTransferSetup();
      await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "other", name: "other", rpcUrl: "http://127.0.0.1:2" });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const answers = {
        getChainId: LOCAL_CHAIN,
        getTokenMetadata: { contract: "currency", name: "Xian", symbol: "XIAN", logoUrl: "https://x.example/logo.png", logoSvg: null }
      };
      const slow = vi.fn(async () => { await gate; return answers[method]; });
      vi.mocked(client[method]).mockImplementationOnce(slow as never);

      const changing = change(controller);
      await vi.waitFor(() => expect(slow).toHaveBeenCalled());
      await controller.removeTrustedDappPolicy(store.current()!.trustedDappPolicies![0]!.id);
      release();
      await changing;

      expect(store.current()?.trustedDappPolicies).toEqual([]);
    });

    it("stays disconnected when the page keeps asking for accounts", async () => {
      const { store, controller } = await trustedTransferSetup();
      const ask = (id: number) => controller.startProviderRequest(`ask-${id}`, ORIGIN, { method: "xian_requestAccounts" });
      const early = Array.from({ length: 5 }, (_, id) => ask(id));
      const disconnected = controller.disconnectOrigin(ORIGIN);
      await Promise.all([...early, disconnected, ask(5), ask(6)]);
      expect(store.current()).toMatchObject({ connectedOrigins: [], trustedDappPolicies: [] });
    });
  });

  it("keeps the active network when another preset is removed, and falls back to local when it is", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient
    });
    await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
    const local = store.current()!.activeNetworkId;
    await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "mine", name: "mine", rpcUrl: "http://127.0.0.1:1", makeActive: true });
    await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "other", name: "other", rpcUrl: "http://127.0.0.1:2" });

    await controller.removeNetworkPreset("other");
    expect(store.current()).toMatchObject({ activeNetworkId: "mine", rpcUrl: "http://127.0.0.1:1" });
    await controller.removeNetworkPreset("mine");
    expect(store.current()?.activeNetworkId).toBe(local);
  });

  describe("provider request records", () => {
    function recordsSetup() {
      const store = createStore();
      const client = createClient();
      const views: ApprovalView[] = [];
      let now = 1_000;
      const controller = new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "test", store, createClient: () => client, now: () => now,
        onApprovalRequested: async (_id, view) => { views.push(view); }
      });
      return { store, client, controller, views, advance: (ms: number) => { now += ms; } };
    }

    async function connected() {
      const setup = recordsSetup();
      await setup.controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
      await approve(setup.controller, "connect", { method: "xian_requestAccounts" });
      return setup;
    }

    async function approve(controller: WalletController, id: string, request: XianProviderRequest) {
      const start = await controller.startProviderRequest(id, ORIGIN, request);
      if (start.status !== "pending") throw new Error(`expected an approval, got ${start.status}`);
      await controller.resolveApproval(start.approvalId, true);
    }

    it("stores nothing for requests it answers at once", async () => {
      const { store, controller } = recordsSetup();
      for (const method of ["xian_getWalletInfo", "xian_accounts", "xian_chainId", "xian_sendCall", "nonsense"]) {
        const start = await controller.startProviderRequest(method, ORIGIN, { method, params: ["x".repeat(1000)] });
        expect(start.status).not.toBe("pending");
      }
      expect(store.currentRequests()).toEqual({});
    });

    it("refuses a request too large to keep for review", async () => {
      const { store, controller } = await connected();
      await expect(controller.startProviderRequest("large", ORIGIN, {
        method: "xian_signMessage", params: [{ message: "x".repeat(1024 * 1024) }]
      })).resolves.toMatchObject({ status: "rejected", error: { message: "provider request is too large" } });
      expect(store.currentRequests()).not.toHaveProperty("large");
      expect(store.currentApprovals()).toEqual({});
    });

    it.each([
      ["parameters nobody reads", "id", { method: "xian_requestAccounts", params: ["\u0000".repeat(5000)] }, /connection request takes no data/],
      ["fields nobody reads", "id", { method: "xian_requestAccounts", note: "x".repeat(5000) }, /connection request takes no data/],
      ["a huge id", "x".repeat(257), { method: "xian_requestAccounts" }, /request id must be a text/],
      ["an id that hides its size", ["x".repeat(5000)] as unknown as string, { method: "xian_requestAccounts" }, /request id must be a text/]
    ])("keeps nothing of a stranger's connection request with %s", async (_case, id, request, message) => {
      const { store, controller } = await connected();
      const stranger = "https://stranger.example";
      await expect(controller.startProviderRequest(id, stranger, request)).resolves.toMatchObject({
        status: "rejected", error: { message: expect.stringMatching(message) }
      });
      expect(Object.keys(store.currentRequests())).toEqual(["connect"]);
      expect(store.currentApprovals()).toEqual({});
      await expect(controller.startProviderRequest("f".repeat(256), stranger, { method: "xian_requestAccounts", params: [{}] }))
        .resolves.toMatchObject({ status: "pending" });
    });

    it("drops answers no page collected once a later request is reviewed", async () => {
      const { store, controller, advance } = await connected();
      const message = { method: "xian_signMessage", params: [{ message: "hello" }] };
      advance(1);
      await approve(controller, "recent", message);
      expect(Object.keys(store.currentRequests())).toEqual(["connect", "recent"]);
      advance(10 * 60 * 1000 - 1);
      await controller.unlockWallet("secret password");
      await controller.startProviderRequest("next", ORIGIN, message);
      expect(Object.keys(store.currentRequests())).toEqual(["recent", "next"]);
    });

    it("signs a bytes argument as it was shown, whatever the store does to typed arrays", async () => {
      const { client, controller, views } = await connected();
      await approve(controller, "bytes", { method: "xian_sendCall", params: [{ intent: {
        contract: "con_app", function: "put", kwargs: { data: new Uint8Array([1, 171]) }, chi: 500
      } }] });
      expect(JSON.stringify(views.at(-1))).toContain("__bytes__");
      expect(vi.mocked(client.buildTx).mock.calls.at(-1)?.[0].kwargs).toEqual({ data: { __bytes__: "01ab" } });
    });

    it.each([new Date(0), new Map([["to", "bob"]]), new Number(5), Object.assign(["bob"], { to: "mallory" })])(
      "refuses %s, which a page can send but no transaction can hold", async (value) => {
        const { store, controller } = await connected();
        await expect(controller.startProviderRequest("odd", ORIGIN, {
          method: "xian_sendCall",
          params: [{ intent: { contract: "currency", function: "transfer", kwargs: { value }, chi: 500 } }]
        })).resolves.toMatchObject({ status: "rejected", error: { message: "provider request contains an unsupported value" } });
        expect(store.currentApprovals()).toEqual({});
      });
  });

  it("auto-approves changed arguments only for explicit broad trusted policies", async () => {
    const store = createStore();
    const client = createClient();
    const onApprovalRequested = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested,
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("approval-send")
        .mockReturnValueOnce("policy-1"),
      now: vi.fn(() => 1_000)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    const trustedRequest = {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: { to: "bob", amount: "5" },
            chi: 500
          }
        }
      ]
    };
    await expect(
      controller.startProviderRequest("request-first-send", ORIGIN, trustedRequest)
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-send"
    });

    await controller.resolveApproval("approval-send", true, { trust: "any" });
    expect(store.current()?.trustedDappPolicies).toEqual([
      expect.objectContaining({
        id: "policy-1",
        contract: "currency",
        function: "transfer",
        argumentScope: "any",
        kwargs: undefined
      })
    ]);

    await expect(
      controller.startProviderRequest("request-changed-send", ORIGIN, {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "currency",
              function: "transfer",
              kwargs: { to: "mallory", amount: "500" },
              chi: 500
            }
          }
        ]
      })
    ).resolves.toMatchObject({
      status: "fulfilled",
      result: expect.objectContaining({
        txHash: expect.stringMatching(/^[a-f0-9]{64}$/i)
      })
    });

    expect(onApprovalRequested).toHaveBeenCalledTimes(2);
  });

  it("removes watched assets while keeping the native asset pinned", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await store.saveState({
      ...(store.current() as StoredWalletState),
      watchedAssets: [
        {
          contract: "currency",
          name: "Xian",
          symbol: "XIAN"
        },
        {
          contract: "con_token",
          name: "Example",
          symbol: "EXP"
        }
      ]
    });

    const nextState = await controller.removeWatchedAsset("con_token");
    expect(nextState.watchedAssets).toEqual([
      expect.objectContaining({
        contract: "currency"
      })
    ]);

    await expect(controller.removeWatchedAsset("currency")).rejects.toThrow(
      "native XIAN asset is pinned"
    );
  });

  it("surfaces detected assets without auto-tracking them", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    const popupState = await controller.getPopupState();
    const detectedAssets = await controller.getDetectedAssets();

    expect(popupState.watchedAssets).toEqual([
      expect.objectContaining({ contract: "currency" })
    ]);
    expect(detectedAssets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contract: "currency",
          tracked: true,
          balance: "12"
        }),
        expect.objectContaining({
          contract: "con_token",
          tracked: false,
          balance: "8"
        })
      ])
    );
  });

  it("tracks detected assets explicitly through the wallet controller", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    const popupState = await controller.trackAsset({
      contract: "con_token",
      name: "Example",
      symbol: "EXP"
    });

    expect(popupState.watchedAssets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contract: "currency"
        }),
        expect.objectContaining({
          contract: "con_token",
          name: "Example",
          symbol: "EXP"
        })
      ])
    );
  });

  it("normalizes JSON-encoded detected token metadata from indexed balances", async () => {
    const store = createStore();
    const client = createClient();
    client.getTokenBalances = vi.fn(async () => ({
      available: true,
      address: "alice",
      items: [
        {
          contract: "con_json_token",
          balance: "1000000",
          name: '"My Token"',
          symbol: '"MTK"',
          logoUrl: '""'
        }
      ],
      total: 1,
      limit: 100,
      offset: 0
    }));
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(controller.getDetectedAssets()).resolves.toEqual([
      {
        contract: "con_json_token",
        name: "My Token",
        symbol: "MTK",
        icon: undefined,
        balance: "1000000",
        tracked: false
      }
    ]);
  });

  it("marks watched assets unavailable when the network does not have them", async () => {
    const store = createStore();
    const client = createClient();
    client.getBalance = vi.fn(async (_address, options) => {
      if (options?.contract === "con_missing") throw new TokenNotFoundError("'con_missing' has no balance");
      return "12";
    });
    client.getContractMethods = vi.fn(async () => []);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.trackAsset({
      contract: "con_missing",
      name: "Missing",
      symbol: "MISS",
      icon: "https://example.com/missing.svg"
    });

    const snapshot = await controller.getAssetBalanceSnapshot();
    expect(snapshot.balances.con_missing).toBeNull();
    expect(
      snapshot.assetNetworkStates["local-node"]?.con_missing?.status
    ).toBe("not_found");
    expect((store.current() as StoredWalletState).watchedAssets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contract: "con_missing" })
      ])
    );
  });

  it("finds accounts by name on the network in use", async () => {
    const client = createClient();
    client.call = vi.fn(async ({ function: name }) => (name === "resolve" ? "c".repeat(64) : name === "get_records" ? {} : null));
    client.getState = vi.fn(async () => null);
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store: createStore(),
      createClient: () => client
    });
    await expect(controller.lookupAccount("alice")).rejects.toThrow();
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

    await expect(controller.lookupAccount("Alice")).resolves.toEqual({ account: "c".repeat(64), name: "alice", image: null });
    expect(client.call).toHaveBeenCalledWith(expect.objectContaining({ contract: "con_nameservice", kwargs: { name: "alice" } }));
  });

  it("reads the staking of the active account", async () => {
    const me = () => account;
    let account = "";
    const answers: Record<string, () => unknown> = {
      get_policy_config: () => ({ unbonding_period_days: 14, min_self_bond: 1, min_total_bond: 1, selection_mode: "manual" }),
      get_validators_page: () => ({ next_cursor: null, validators: [{
        account: "d".repeat(64), status: "active", active: true, meets_min_bonds: true, jailed: false, moniker: "Berlin", commission_bps: 500,
        pending_slash_count: 0, self_bond: 5, locked_bonus: 0, locked_bonus_until: null, total_bond: 5
      }] }),
      get_pending_unbond_page: () => ({ next_cursor: null, unbonds: [{
        unbond_id: 1, validator: "d".repeat(64), owner: me(), amount: { __fixed__: "2.5" }, kind: "delegation", unlock_at: "2026-01-01 00:00:00", unbonding_period_days: 14
      }] })
    };
    const client = Object.assign(createClient(), {
      call: vi.fn(async ({ function: name }: { function: string }) => answers[name]!()),
      getState: vi.fn(async (): Promise<unknown> => null),
      getContractMethods: vi.fn(async () => [{ name: "get_validators_page", arguments: [] }]),
      getEventPage: vi.fn(async (_contract: string, _event: string, filters: object) => {
        expect(filters).toEqual({ delegator: account });
        return { items: [{ dataIndexed: { recipient: account }, data: { amount: 3 } }], scannedId: 1, full: false };
      })
    });
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store: createStore(),
      createClient: () => client as unknown as WalletNetworkClient
    });
    account = (await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY })).popupState.publicKey!;

    const staking = await controller.getStaking();
    expect(staking).toMatchObject({ terms: { days: 14 }, leaving: [{ amount: "2.5", validator: { name: "Berlin" } }] });
    // It travels as a runtime message.
    expect(JSON.parse(JSON.stringify(staking))).toEqual(staking);
    await expect(controller.getStakingRewards()).resolves.toBe("3");
    await expect(controller.getStakeToFetch()).resolves.toBe("2.5");
  });

  describe("the price of XIAN", () => {
    const EVERY_STATE: Record<string, unknown> = {
      "toks_to_pair:con_usd:currency": 7, "pairs:7:reserve0": { __fixed__: "500" }, "pairs:7:reserve1": { __fixed__: "2000" }
    };
    const priced = async (states: Record<string, unknown> | "offline", dollarToken?: string) => {
      const client = Object.assign(createClient(), {
        getState: vi.fn(async (_contract: string, variable: string, keys: string[]): Promise<unknown> => {
          if (states === "offline") throw new Error("fetch failed");
          return states[[variable, ...keys].join(":")] ?? null;
        })
      });
      const controller = new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store: createStore(),
        createClient: () => client as unknown as WalletNetworkClient
      });
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, name: "mine", rpcUrl: "http://127.0.0.1:1", dollarToken, makeActive: true });
      return controller;
    };
    afterEach(() => vi.unstubAllGlobals());

    it("comes from the pool with the dollar token of the network, times the exchange rate", async () => {
      const fetchRate = vi.fn(async () => ({ ok: true, json: async () => ({ rates: { EUR: 0.5 } }) }));
      vi.stubGlobal("fetch", fetchRate);
      const controller = await priced(EVERY_STATE, " con_usd ");
      await expect(controller.getXianPrice("USD")).resolves.toBe(0.25);
      expect(fetchRate).not.toHaveBeenCalled();
      await expect(controller.getXianPrice("EUR")).resolves.toBe(0.125);
    });

    it.each([
      ["no dollar token", EVERY_STATE, undefined, "To see USD, set a dollar token for this network in Settings → Networks."],
      ["no pool", {}, "con_usd", "There is no price for XIAN on this network yet."],
      ["no answer", "offline" as const, "con_usd", "The price of XIAN could not be loaded."]
    ])("says what is missing: %s", async (_, states, dollarToken, message) => {
      await expect((await priced(states, dollarToken)).getXianPrice("USD")).rejects.toThrow(message);
    });

    it("sends the user of the built-in network, which can't be edited, to a new one", async () => {
      const controller = await priced(EVERY_STATE, "con_usd");
      await controller.switchNetwork("local-node");
      await expect(controller.getXianPrice("USD")).rejects.toThrow("add a network with one in Settings → Networks.");
    });
  });

  it("keeps what a network says about accounts when it is edited", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => createClient() as unknown as WalletNetworkClient
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "mine", name: "mine", rpcUrl: "http://127.0.0.1:1", dollarToken: "con_usd" });
    const saved = async () => (await store.loadState())!.networkPresets.find(({ id }) => id === "mine")!;
    const state = (await store.loadState())!;
    await store.saveState({ ...state, networkPresets: state.networkPresets.map((preset) => preset.id === "mine" ? { ...preset, strictAccounts: true } : preset) });

    await controller.saveNetworkPreset({ chainId: LOCAL_CHAIN, id: "mine", name: "ours", rpcUrl: "http://127.0.0.1:1", dollarToken: "" });
    expect(await saved()).toMatchObject({ name: "ours", strictAccounts: true });
    expect((await saved()).dollarToken).toBeUndefined();
  });

  it("reads what the owner of a name needs", async () => {
    const pages: Record<string, object[]> = { NameRegistered: [{ dataIndexed: { name: "alice" } }] };
    const answers: Record<string, unknown> = { primary_name: null, expiry_of: "2027-12-23 17:25:23.274418", get_records: {} };
    const states: Record<string, unknown> = { enabled: true, mint_price: 5, registration_period: 365 };
    let owner = "";
    const client = Object.assign(createClient(), {
      call: vi.fn(async ({ function: name }: { function: string }) => (name === "resolve" ? owner : answers[name])),
      getState: vi.fn(async (contract: string, variable: string): Promise<unknown> =>
        contract === "currency" ? null : states[variable] ?? null),
      getEventPage: vi.fn(async (_contract: string, event: string) => ({ items: pages[event] ?? [], scannedId: 1, full: false })),
      getRecentEvents: vi.fn(async () => ({ items: [] })),
      listTxsBySender: vi.fn(async () => [])
    });
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store: createStore(),
      createClient: () => client as unknown as WalletNetworkClient
    });
    owner = (await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY })).popupState.publicKey!;

    const offer = { open: true, price: "5", days: 365, foreverPrice: null, approved: "0" };
    await expect(controller.getNameOffer()).resolves.toEqual(offer);
    await expect(controller.getNames(["alice", "bob"])).resolves.toEqual({
      // Runtime messages carry no Date, so the time is a number.
      names: ["alice", "bob"].map((name) => ({ name, primary: false, expires: Date.UTC(2027, 11, 23, 17, 25, 23), avatar: null, image: null })),
      complete: true
    });
    await expect(controller.getNameStanding("alice")).resolves.toBe("own");
    await expect(controller.getNamePictures()).resolves.toEqual([]);
    await expect(controller.getNamePicture("con_nft/1")).resolves.toBeNull();
    answers.expiry_of = null;
    await expect(controller.getNames([])).resolves.toMatchObject({ names: [{ name: "alice", expires: null }] });
    states.permanent = true;
    await expect(controller.getNames([])).resolves.toMatchObject({ names: [{ name: "alice", expires: "forever" }] });
  });

  it("says when a token's contract does not exist, and keeps one that only has no name", async () => {
    const client = createClient();
    client.getTokenMetadata = vi.fn(async (contract: string) => ({ contract, name: null, symbol: null, logoUrl: null, logoSvg: null }));
    client.getBalance = vi.fn(async (_address, options) => {
      if (options?.contract === "con_nope") throw new TokenNotFoundError("'con_nope' has no balance for me. Is it the name of a token?");
      return 0;
    });
    client.getContractMethods = vi.fn(async (contract: string) =>
      contract === "con_plain" ? [{ name: "transfer", arguments: [] }] : []
    );
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store: createStore(),
      createClient: () => client
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

    await expect(controller.getTokenMetadata("con_nope")).rejects.toThrow("Module con_nope not found");
    await expect(controller.getTokenMetadata("con_plain")).resolves.toMatchObject({ contract: "con_plain", name: null });
    await controller.trackAsset({ contract: "con_plain" });
    await controller.trackAsset({ contract: "con_nope" });
    const { assetNetworkStates } = await controller.getAssetBalanceSnapshot();
    expect(assetNetworkStates["local-node"]).toMatchObject({ con_plain: { status: "available" }, con_nope: { status: "not_found" } });
  });

  it("prefers a logo on the chain to one on a server that would see who is looking", async () => {
    const store = createStore();
    const client = createClient();
    client.getTokenMetadata = vi.fn(async (contract: string) => ({
      contract,
      name: "Example",
      symbol: "EXP",
      logoUrl: "https://x.example/logo.png",
      logoSvg: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'></svg>"
    }));

    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(controller.getTokenMetadata("con_token")).resolves.toEqual({
      contract: "con_token",
      name: "Example",
      symbol: "EXP",
      logoUrl: "https://x.example/logo.png",
      logoSvg: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'></svg>"
    });

    const popupState = await controller.trackAsset({
      contract: "con_token",
      name: "Example",
      symbol: "EXP"
    });

    expect(popupState.watchedAssets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contract: "con_token",
          icon: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'></svg>"
        })
      ])
    );

    expect(await controller.getPopupState()).toMatchObject({
      watchedAssets: expect.arrayContaining([expect.objectContaining({ contract: "currency", icon: expect.stringContaining("<svg") })])
    });
  });

  it("detects DEX deployment and returns trade snapshot state", async () => {
    const store = createStore();
    const client = createClient();
    client.getContractMethods = vi.fn(async (contract: string) =>
      contract === "con_dex"
        ? [
            { name: "swapExactTokensForTokens", arguments: [] },
            {
              name: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
              arguments: []
            }
          ]
        : []
    );
    client.getState = vi.fn(
      async (contract: string, variable: string, keys: string[] = []) => {
        if (contract === "con_pairs" && variable === "pairs_num") return 1;
        if (contract === "con_pairs" && variable === "pairs") {
          const [, field] = keys;
          if (field === "token0") return "currency";
          if (field === "token1") return "con_token";
          if (field === "reserve0") return "100";
          if (field === "reserve1") return "50";
          if (field === "totalSupply") return "70";
          if (field === "blockTimestampLast") return "2026-01-01T00:00:00Z";
          if (field === "creationTime") return "2026-01-01T00:00:00Z";
        }
        if (variable === "metadata" && keys[0] === "precision") return 8;
        if (variable === "approvals" && keys[1] === "con_dex") {
          return contract === "currency" ? "25" : "0";
        }
        if (
          contract === "con_dex" &&
          variable === "fee_on_transfer_tokens" &&
          keys[0] === "con_token"
        ) {
          return true;
        }
        return null;
      }
    );
    client.call = vi.fn(async () => 30);
    client.getBalance = vi.fn(async (_address, options) =>
      options?.contract === "currency" ? "42" : "7"
    );
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      now: vi.fn(() => 123)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    const snapshot = await controller.getDexSnapshot();

    expect(snapshot.available).toBe(true);
    expect(snapshot.pairs).toEqual([
      expect.objectContaining({
        id: 1,
        token0: "currency",
        token1: "con_token",
        reserve0: "100",
        reserve1: "50"
      })
    ]);
    expect(snapshot.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contract: "currency",
          balance: "42",
          allowance: "25",
          feeOnTransfer: false
        }),
        expect.objectContaining({
          contract: "con_token",
          balance: "7",
          allowance: "0",
          feeOnTransfer: true
        })
      ])
    );
  });

  it("does not know a balance that cannot be read, and still knows the others", async () => {
    const client = createClient();
    client.getContractMethods = vi.fn(async () => ["swapExactTokensForTokens", "swapExactTokensForTokensSupportingFeeOnTransferTokens"].map((name) => ({ name, arguments: [] })));
    client.getState = vi.fn(async (contract, variable, keys = []) => {
      if (variable === "pairs_num") return 1;
      const pair: Record<string, unknown> = { token0: "currency", token1: "con_token", reserve0: "100", reserve1: "50", totalSupply: "25" };
      return contract === "con_pairs" ? pair[String(keys[1])] ?? null : null;
    });
    client.getBalance = vi.fn(async (_address, options) => {
      if (options?.contract === "con_token") throw new TransportError("the node is busy");
      return "42";
    });
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store: createStore(),
      createClient: () => client
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await controller.trackAsset({ contract: "con_token" });

    const { tokens } = await controller.getDexSnapshot();
    expect(tokens.map(({ contract, balance }) => [contract, balance]).sort()).toEqual([["con_token", null], ["currency", "42"]]);
    const { balances, assetNetworkStates } = await controller.getAssetBalanceSnapshot();
    expect(balances).toMatchObject({ currency: "42", con_token: null });
    expect(assetNetworkStates["local-node"]).toMatchObject({ con_token: { status: "unknown" } });
  });

  it("reports DEX unavailable when con_dex swap exports are missing", async () => {
    const store = createStore();
    const client = createClient();
    client.getContractMethods = vi.fn(async () => []);
    client.getState = vi.fn(async () => null);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      now: vi.fn(() => 123)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    const snapshot = await controller.getDexSnapshot();

    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toContain("con_dex");
    expect(snapshot.pairs).toEqual([]);
    expect(snapshot.tokens).toEqual([]);
  });

  it("filters contract methods to exported functions when source metadata is available", async () => {
    const store = createStore();
    const client = createClient();
    client.getContractMethods = vi.fn(async () => [
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      },
      {
        name: "balance_of",
        arguments: [{ name: "address", type: "str" }]
      },
      {
        name: "private_helper",
        arguments: []
      }
    ]);
    client.getContractSource = vi.fn(async () => `
@export
def transfer(amount: decimal, to: str):
    pass

@export(typecheck=False)
def balance_of(address: str):
    return 0

def private_helper():
    return "hidden"
`);

    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(controller.getContractMethods("currency")).resolves.toEqual([
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      },
      {
        name: "balance_of",
        arguments: [{ name: "address", type: "str" }]
      }
    ]);
  });

  it("filters contract methods to exported functions when IR metadata is available", async () => {
    const store = createStore();
    const client = createClient();
    client.getContractMethods = vi.fn(async () => [
      {
        name: "seed",
        arguments: [{ name: "vk", type: "str" }]
      },
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      },
      {
        name: "balance_of",
        arguments: [{ name: "address", type: "str" }]
      },
      {
        name: "private_helper",
        arguments: []
      }
    ]);
    client.getContractIr = vi.fn(async () =>
      JSON.stringify({
        vm_profile: "xian_vm_v1",
        functions: [
          { name: "seed", visibility: "construct" },
          { name: "transfer", visibility: "export" },
          { name: "balance_of", decorators: [{ name: "export" }] },
          { name: "private_helper", visibility: "private" }
        ]
      })
    );
    client.getContractSource = vi.fn(async () => {
      throw new Error("source should not be needed when IR has export metadata");
    });

    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(controller.getContractMethods("currency")).resolves.toEqual([
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      },
      {
        name: "balance_of",
        arguments: [{ name: "address", type: "str" }]
      }
    ]);
    expect(client.getContractSource).not.toHaveBeenCalled();
  });

  it("falls back to source metadata when contract IR has no export flags", async () => {
    const store = createStore();
    const client = createClient();
    client.getContractMethods = vi.fn(async () => [
      {
        name: "seed",
        arguments: []
      },
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      },
      {
        name: "private_helper",
        arguments: []
      }
    ]);
    client.getContractIr = vi.fn(async () =>
      JSON.stringify({
        vm_profile: "xian_vm_v1",
        functions: [
          { name: "seed", parameters: [] },
          { name: "transfer", parameters: [] },
          { name: "private_helper", parameters: [] }
        ]
      })
    );
    client.getContractSource = vi.fn(async () => `
@construct
def seed():
    pass

@export
def transfer(amount: decimal, to: str):
    pass

def private_helper():
    return "hidden"
`);

    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(controller.getContractMethods("currency")).resolves.toEqual([
      {
        name: "transfer",
        arguments: [
          { name: "amount", type: "decimal" },
          { name: "to", type: "str" }
        ]
      }
    ]);
    expect(client.getContractSource).toHaveBeenCalledWith("currency");
  });

  it("saves network presets and switches chains through configured presets", async () => {
    const store = createStore();
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: (state) => ({
        getChainId: vi.fn(async () =>
          state.activeNetworkId === "mainnet-preset" ? "xian-other" : LOCAL_CHAIN
        ),
        getState: vi.fn(async () => null),
        getBalance: vi.fn(async () => "12"),
        getTokenBalances: vi.fn(async () => ({
          available: true,
          address: state.publicKey,
          items: [],
          total: 0,
          limit: 100,
          offset: 0
        })),
        getTokenMetadata: vi.fn(async (contract: string) => ({
          contract,
          name: contract,
          symbol: contract.toUpperCase(),
          logoUrl: null,
          logoSvg: null
        })),
        estimateChi: vi.fn(async () => ({
          estimated: 12_000
        })),
        getContractMethods: vi.fn(async () => []),
        buildTx: vi.fn(async (intent) => ({
          payload: {
            chain_id: intent.chainId ?? LOCAL_CHAIN,
            contract: intent.contract,
            function: intent.function,
            kwargs: intent.kwargs,
            nonce: 7,
            sender: intent.sender,
            chi_supplied: intent.chiSupplied ?? intent.chi ?? 50_000
          }
        })),
        signTx: vi.fn(async (tx) => ({
          payload: tx.payload,
          metadata: { signature: "signed" }
        })),
        broadcastTx: vi.fn(async (tx) => ({
          submitted: true,
          admission: "accepted",
          finalized: false,
          txHash: "ABC123",
          mode: "checktx",
          nonce: tx.payload.nonce,
          chiSupplied: tx.payload.chi_supplied,
          response: {}
        }))
      }),
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-1")
        .mockReturnValueOnce("mainnet-preset")
        .mockReturnValueOnce("approval-switch")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-1", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-1", true);

    const savedState = await controller.saveNetworkPreset({
      name: "Mainnet",
      chainId: "xian-other",
      rpcUrl: "https://rpc.mainnet.example",
      dashboardUrl: "https://dashboard.mainnet.example",
      makeActive: false
    });

    expect(savedState.networkPresets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "mainnet-preset",
          name: "Mainnet",
          chainId: "xian-other"
        })
      ])
    );
    expect(savedState.activeNetworkName).toBe("Local node");

    const switched = await controller.startProviderRequest("request-2", ORIGIN, {
      method: "xian_switchChain",
      params: [{ chainId: "xian-other" }]
    });

    expect(switched).toEqual({
      status: "pending",
      approvalId: "approval-switch"
    });
    expect(onProviderEvent).not.toHaveBeenCalledWith(
      "chainChanged",
      ["xian-other"],
      ORIGIN
    );
    await expect(
      controller.getApprovalView("approval-switch")
    ).resolves.toMatchObject({
      kind: "switchChain",
      title: "Switch network",
      account: store.current()?.publicKey,
      chainId: LOCAL_CHAIN
    });
    expect(store.currentApprovals()["approval-switch"]?.context).toEqual({
      account: store.current()?.publicKey,
      network: {
        presetId: "local-node",
        rpcUrl: "http://127.0.0.1:26657",
        configuredChainId: LOCAL_CHAIN,
        chainId: LOCAL_CHAIN
      },
      targetNetwork: {
        presetId: "mainnet-preset",
        rpcUrl: "https://rpc.mainnet.example",
        configuredChainId: "xian-other",
        chainId: "xian-other"
      }
    });

    await controller.resolveApproval("approval-switch", true);
    await expect(
      controller.getProviderRequestStatus("request-2")
    ).resolves.toEqual({
      status: "fulfilled",
      result: null
    });

    const popupState = await controller.getPopupState();
    expect(popupState.activeNetworkId).toBe("mainnet-preset");
    expect(popupState.activeNetworkName).toBe("Mainnet");
    expect(popupState.chainId).toBe("xian-other");
    expect(onProviderEvent).toHaveBeenLastCalledWith(
      "chainChanged",
      ["xian-other"],
      ORIGIN
    );
  });

  it("rejects unconnected and user-rejected chain switch requests without changing networks", async () => {
    const store = createStore();
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: (state) => ({
        ...createClient(),
        getChainId: vi.fn(async () =>
          state.activeNetworkId === "test-preset" ? "xian-test" : LOCAL_CHAIN
        )
      }),
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi
        .fn()
        .mockReturnValueOnce("approval-connect")
        .mockReturnValueOnce("test-preset")
        .mockReturnValueOnce("approval-switch")
        .mockReturnValueOnce("approval-stale-target")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);
    await controller.saveNetworkPreset({
      name: "Test",
      chainId: "xian-test",
      rpcUrl: "https://rpc.test.example",
      makeActive: false
    });

    await expect(
      controller.startProviderRequest("request-malicious", "https://evil.example", {
        method: "xian_switchChain",
        params: [{ chainId: "xian-test" }]
      })
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "site is not connected to this wallet"
      })
    });
    expect(store.currentApprovals()).toEqual({});

    await expect(
      controller.startProviderRequest("request-switch", ORIGIN, {
        method: "xian_switchChain",
        params: [{ chainId: "xian-test" }]
      })
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-switch"
    });
    await controller.resolveApproval("approval-switch", false);

    await expect(
      controller.getProviderRequestStatus("request-switch")
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "user rejected the request"
      })
    });
    expect((await controller.getPopupState()).activeNetworkId).toBe("local-node");
    expect(onProviderEvent).not.toHaveBeenCalledWith(
      "chainChanged",
      ["xian-test"],
      ORIGIN
    );

    await controller.startProviderRequest("request-stale-target", ORIGIN, {
      method: "xian_switchChain",
      params: [{ chainId: "xian-test" }]
    });
    await controller.saveNetworkPreset({
      id: "test-preset",
      name: "Test moved",
      chainId: "xian-test",
      rpcUrl: "https://rpc-2.test.example",
      makeActive: false
    });
    await controller.resolveApproval("approval-stale-target", true);
    await expect(
      controller.getProviderRequestStatus("request-stale-target")
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "requested network changed after this request was reviewed"
      })
    });
    expect((await controller.getPopupState()).activeNetworkId).toBe("local-node");
  });

  it("rejects dismissed approvals after restart and preserves the rejection status", async () => {
    const store = createStore();
    const client = createClient();
    const createId = vi
      .fn()
      .mockReturnValueOnce("approval-connect")
      .mockReturnValueOnce("approval-sign");

    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId
    });

    await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controllerA.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controllerA.resolveApproval("approval-connect", true);

    const start = await controllerA.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "sign me" }]
    });

    expect(start).toEqual({
      status: "pending",
      approvalId: "approval-sign"
    });

    const controllerB = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controllerB.unlockWallet("secret password");
    await expect(controllerB.getApprovalView("approval-sign")).resolves.toMatchObject({
      title: "Sign message"
    });
    await expect(controllerB.dismissApproval("approval-sign")).resolves.toBe(true);

    await expect(controllerB.getProviderRequestStatus("request-sign")).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "approval dismissed",
        name: "ProviderUnauthorizedError"
      })
    });
    await expect(controllerB.dismissApproval("approval-sign")).resolves.toBe(false);
  });

  it("locks and unlocks the wallet while enforcing reconnect and password checks", async () => {
    const store = createStore();
    const client = createClient();
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi.fn(() => "approval-connect")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    const locked = await controller.lockWallet();
    expect(locked.unlocked).toBe(false);
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      4,
      "accountsChanged",
      [[]],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      5,
      "disconnect",
      [{ code: 4100, message: "wallet disconnected" }],
      ORIGIN
    );

    await expect(controller.unlockWallet("wrong-secret")).rejects.toThrow(
      "That password is not right."
    );

    await expect(
      controller.startProviderRequest("request-sign-locked", ORIGIN, {
        method: "xian_signMessage",
        params: [{ message: "sign me" }]
      })
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "wallet is locked",
        name: "ProviderUnauthorizedError"
      })
    });

    const accountsWhileLocked = await controller.startProviderRequest(
      "request-accounts-locked",
      ORIGIN,
      {
        method: "xian_accounts"
      }
    );
    expect(accountsWhileLocked).toEqual({
      status: "fulfilled",
      result: []
    });

    const unlocked = await controller.unlockWallet("secret password");
    expect(unlocked.unlocked).toBe(true);
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      6,
      "connect",
      [{ chainId: LOCAL_CHAIN }],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      7,
      "accountsChanged",
      [[store.current()?.publicKey]],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      8,
      "chainChanged",
      [LOCAL_CHAIN],
      ORIGIN
    );
  });

  it("unlocks without waiting for reconnect lifecycle broadcasts", async () => {
    const onProviderEvent = vi.fn(() => new Promise<void>(() => undefined));
    const store = createStore();
    const client = createClient();
    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await store.saveState({
      ...(store.current() as StoredWalletState),
      connectedOrigins: [ORIGIN]
    });
    await store.clearUnlockedSession();

    const controllerB = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent
    });

    // The broadcast never settles, so an unlock that awaited it would never
    // resolve. No wall-clock race: the password KDF is slow under load.
    const unlocked = await controllerB.unlockWallet("secret password");

    expect(unlocked.unlocked).toBe(true);
    await vi.waitFor(() => expect(onProviderEvent).toHaveBeenCalled());
  });

  it("treats stalled chain id lookups as unreachable in popup state", async () => {
    const store = createStore();
    const client = createClient();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined)
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    vi.useFakeTimers();
    try {
      vi.mocked(client.getChainId).mockImplementation(
        () => new Promise<string>(() => undefined)
      );

      const popupPromise = controller.getPopupState();
      await vi.runOnlyPendingTimersAsync();

      await expect(popupPromise).resolves.toMatchObject({
        hasWallet: true,
        unlocked: true,
        resolvedChainId: undefined,
        networkStatus: "unreachable"
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires a new connect approval after a site disconnects", async () => {
    const store = createStore();
    const client = createClient();
    const createId = vi
      .fn()
      .mockReturnValueOnce("approval-connect")
      .mockReturnValueOnce("approval-reconnect");
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);
    await controller.disconnectOrigin(ORIGIN);

    await expect(
      controller.startProviderRequest("request-sign", ORIGIN, {
        method: "xian_signMessage",
        params: [{ message: "hello again" }]
      })
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "site is not connected to this wallet",
        name: "ProviderUnauthorizedError"
      })
    });

    await expect(
      controller.startProviderRequest("request-reconnect", ORIGIN, {
        method: "xian_requestAccounts"
      })
    ).resolves.toEqual({
      status: "pending",
      approvalId: "approval-reconnect"
    });
  });

  it("restores a valid unlocked session after controller restart and locks after expiry", async () => {
    const store = createStore();
    const client = createClient();
    const baseNow = 1_000_000;

    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      now: vi.fn(() => baseNow)
    });

    const created = await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    expect(store.currentSession()).toMatchObject({
      publicKey: created.popupState.publicKey,
      expiresAt: baseNow + 5 * 60 * 1000
    });
    expect(store.currentSession()).not.toHaveProperty("privateKey");
    expect(store.currentSession()).not.toHaveProperty("mnemonic");
    expect(store.currentSession()).toHaveProperty("sessionKey", expect.any(String));

    const controllerB = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      now: vi.fn(() => baseNow + 60_000)
    });

    const popupAfterRestart = await controllerB.getPopupState();
    expect(popupAfterRestart.unlocked).toBe(true);
    expect(popupAfterRestart.publicKey).toBe(created.popupState.publicKey);
    expect(store.currentSession()).toMatchObject({
      publicKey: created.popupState.publicKey,
      expiresAt: baseNow + 5 * 60 * 1000
    });

    const controllerC = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      now: vi.fn(() => baseNow + 5 * 60 * 1000 + 1)
    });

    const popupAfterExpiry = await controllerC.getPopupState();
    expect(popupAfterExpiry.unlocked).toBe(false);
    expect(store.currentSession()).toBeNull();
  });

  it("expires the active in-memory session and reports locked popup state", async () => {
    const store = createStore();
    const client = createClient();
    const baseNow = 1_000_000;
    let now = baseNow;
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi.fn(() => "approval-connect"),
      now: vi.fn(() => now)
    });

    const created = await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    expect(created.popupState).toMatchObject({
      unlocked: true,
      sessionExpiresAt: baseNow + UNLOCKED_SESSION_TIMEOUT_MS
    });

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);

    now = baseNow + UNLOCKED_SESSION_TIMEOUT_MS + 1;

    const popupAfterExpiry = await controller.getPopupState();
    expect(popupAfterExpiry.unlocked).toBe(false);
    expect(popupAfterExpiry.sessionExpiresAt).toBeUndefined();
    expect(store.currentSession()).toBeNull();
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      4,
      "accountsChanged",
      [[]],
      ORIGIN
    );
    expect(onProviderEvent).toHaveBeenNthCalledWith(
      5,
      "disconnect",
      [{ code: 4100, message: "wallet disconnected" }],
      ORIGIN
    );

    await expect(
      controller.startProviderRequest("request-sign-expired", ORIGIN, {
        method: "xian_signMessage",
        params: [{ message: "sign me" }]
      })
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "wallet is locked",
        name: "ProviderUnauthorizedError"
      })
    });
  });

  it("keeps the current session unlocked when auto-lock is disabled and restores five-minute expiry on the next unlock", async () => {
    const store = createStore();
    const client = createClient();
    const baseNow = 1_000_000;
    let now = baseNow;
    let autoLockEnabled = false;
    const getUnlockedSessionExpiry = vi.fn((currentNow: number) =>
      autoLockEnabled ? currentNow + UNLOCKED_SESSION_TIMEOUT_MS : Number.MAX_SAFE_INTEGER
    );

    const controllerA = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      now: vi.fn(() => now),
      getUnlockedSessionExpiry
    });

    const created = await controllerA.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    expect(store.currentSession()).toMatchObject({
      publicKey: created.popupState.publicKey,
      expiresAt: Number.MAX_SAFE_INTEGER
    });

    now = baseNow + 10 * 60 * 1000;
    autoLockEnabled = true;

    await controllerA.sendDirectTransaction({
      reviewedContext: signingContextForPopup(await controllerA.getPopupState()),
      contract: "currency",
      function: "transfer",
      kwargs: { to: "bob", amount: "5" }
    });

    expect(store.currentSession()).toMatchObject({
      publicKey: created.popupState.publicKey,
      expiresAt: Number.MAX_SAFE_INTEGER
    });

    await controllerA.lockWallet();

    const relockNow = baseNow + 11 * 60 * 1000;
    const controllerC = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      now: vi.fn(() => relockNow),
      getUnlockedSessionExpiry
    });

    await controllerC.unlockWallet("secret password");

    expect(store.currentSession()).toMatchObject({
      expiresAt: relockNow + UNLOCKED_SESSION_TIMEOUT_MS
    });
    expect(store.currentSession()).not.toHaveProperty("privateKey");
    expect(store.currentSession()).not.toHaveProperty("mnemonic");
    expect(store.currentSession()).toHaveProperty("sessionKey", expect.any(String));
  });

  it("re-syncs the unlocked signer when the active account is removed", async () => {
    const store = createStore();
    const client = createClient();
    const onProviderEvent = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      onProviderEvent,
      createId: vi.fn(() => "approval-connect")
    });

    const created = await controller.createOrImportWallet({
      password: "secret password",
      createWithMnemonic: true
    });
    const primaryPublicKey = created.popupState.publicKey;

    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-connect", true);
    const addedAccountState = (await controller.addAccount()).popupState;
    expect(addedAccountState.publicKey).not.toBe(primaryPublicKey);

    onProviderEvent.mockClear();

    const nextState = await controller.removeAccount(
      addedAccountState.activeAccountIndex
    );
    expect(nextState.publicKey).toBe(primaryPublicKey);
    expect(nextState.unlocked).toBe(true);

    await controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(await controller.getPopupState()),
      contract: "currency",
      function: "transfer",
      kwargs: { to: "bob", amount: "5" }
    });

    expect(client.buildTx).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sender: primaryPublicKey
      })
    );
    expect(onProviderEvent).toHaveBeenCalledWith(
      "accountsChanged",
      [[primaryPublicKey]],
      ORIGIN
    );
  });

  it("round-trips the active account and network through wallet backups", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "mainnet-preset")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      createWithMnemonic: true
    });
    const accountTwo = (await controller.addAccount()).popupState;

    await controller.saveNetworkPreset({
      name: "Mainnet",
      chainId: LOCAL_CHAIN,
      rpcUrl: "https://rpc.mainnet.example",
      dashboardUrl: "https://dashboard.mainnet.example",
      makeActive: true
    });

    await expect(controller.exportWallet("short")).rejects.toThrow("The password needs at least 12 characters.");
    const backup = await controller.exportWallet("backup-password");
    const decryptedBackup = await decryptWalletBackup(backup, "backup-password");
    expect(decryptedBackup.activeAccountIndex).toBe(accountTwo.activeAccountIndex);
    expect(decryptedBackup.activeNetworkId).toBe("mainnet-preset");

    const restored = await controller.importWalletBackup(backup, "backup-password");
    expect(restored.activeAccountIndex).toBe(accountTwo.activeAccountIndex);
    expect(restored.publicKey).toBe(accountTwo.publicKey);
    expect(restored.activeNetworkId).toBe("mainnet-preset");
    expect(store.currentSession()).toMatchObject({
      publicKey: restored.publicKey
    });
    expect(store.currentSession()).not.toHaveProperty("privateKey");
    expect(store.currentSession()).not.toHaveProperty("mnemonic");
    expect(store.currentSession()).toHaveProperty("sessionKey", expect.any(String));

    await expect(controller.addAccount()).resolves.toMatchObject({
      popupState: { activeAccountIndex: 2 }
    });
  });

  describe("a wallet that takes the place of another", () => {
    const PASSWORD = "secret password";
    async function walletAndBackup() {
      const store = createStore();
      const controllerOf = (own: MemoryStore) => new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store: own,
        createClient: () => createClient(),
        onApprovalRequested: vi.fn(async () => undefined)
      });
      const other = controllerOf(createStore());
      await other.createOrImportWallet({ password: PASSWORD, createWithMnemonic: true });
      const backup = await decryptWalletBackup(await other.exportWallet(PASSWORD), PASSWORD);
      const controller = controllerOf(store);
      await controller.createOrImportWallet({ password: PASSWORD, createWithMnemonic: true });
      return { store, controller, backup, restart: () => controllerOf(store) };
    }
    const lan = { id: "lan", name: "LAN", rpcUrl: "http://192.168.1.5:26657" };

    it.each([
      ["a backup with a network it refuses", async (controller: WalletController, backup: WalletBackupPayload) =>
        controller.importWalletBackup(await encryptWalletBackupPayload({ ...backup, networkPresets: [lan] }, PASSWORD), PASSWORD)],
      ["a backup with damaged private notes", async (controller: WalletController, backup: WalletBackupPayload) =>
        controller.importWalletBackup(await encryptWalletBackupPayload({ ...backup, privateProfiles: { bad: 1 } as never }, PASSWORD), PASSWORD)],
      ["a setup with a network it refuses", async (controller: WalletController) =>
        controller.createOrImportWallet({ password: PASSWORD, createWithMnemonic: true, rpcUrl: lan.rpcUrl })]
    ])("changes nothing when that fails: %s", async (_case, replace) => {
      const { store, controller, backup, restart } = await walletAndBackup();
      const before = [store.current(), store.currentSession()];
      await expect(replace(controller, backup)).rejects.toThrow();
      expect([store.current(), store.currentSession()]).toEqual(before);

      // An account made now has to belong to the wallet it is shown in.
      const { popupState: { publicKey } } = await controller.addAccount();
      await controller.lockWallet();
      await expect(restart().unlockWallet(PASSWORD)).resolves.toMatchObject({ publicKey, unlocked: true });
    });

    it.each(["saveState", "saveUnlockedSession"] as const)("is whole or not there when the worker stops at %s", async (step) => {
      const { store, controller, backup, restart } = await walletAndBackup();
      const address = () => store.current()!.accounts![0]!.publicKey, old = address();
      const encrypted = await encryptWalletBackupPayload(backup, "another password");
      const write = store[step].bind(store);
      store[step] = vi.fn(async () => { throw new Error("stopped"); });
      await expect(controller.importWalletBackup(encrypted, "another password")).rejects.toThrow("stopped");
      store[step] = write as never;

      const next = restart();
      const publicKey = address();
      expect((await next.getPopupState()).unlocked).toBe(false);
      await expect(next.unlockWallet(publicKey === old ? PASSWORD : "another password")).resolves.toMatchObject({ publicKey, unlocked: true });
    });
  });

  it("requires explicit opt-in for remote HTTP network presets", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "lan-preset")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    await expect(
      controller.saveNetworkPreset({
        name: "LAN node",
        rpcUrl: "http://192.168.1.10:26657"
      })
    ).rejects.toThrow("turn on “Allow HTTP data transfers”");

    const updated = await controller.saveNetworkPreset({
      name: "LAN node",
      chainId: LOCAL_CHAIN,
      rpcUrl: "http://192.168.1.10:26657",
      allowInsecureHttp: true,
      makeActive: true
    });

    expect(updated.networkPresets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "lan-preset",
          rpcUrl: "http://192.168.1.10:26657",
          allowInsecureHttp: true
        })
      ])
    );
  });

  it("does not persist RPC presets with unsupported transports", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined)
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    const before = structuredClone(store.current());

    await expect(controller.saveNetworkPreset({
      name: "Unsupported node", rpcUrl: "ftp://node.example", allowInsecureHttp: true, makeActive: true
    })).rejects.toThrow("The node address must start with http:// or https://.");
    expect(store.current()).toEqual(before);
  });

  it("accepts bracketed IPv6 loopback RPC presets without remote HTTP opt-in", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "ipv6-loopback-preset")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });

    const updated = await controller.saveNetworkPreset({
      name: "IPv6 loopback",
      chainId: LOCAL_CHAIN,
      rpcUrl: "http://[::1]:26657",
      dashboardUrl: "http://[::1]:8080",
      makeActive: true
    });

    expect(updated.networkPresets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "ipv6-loopback-preset",
          rpcUrl: "http://[::1]:26657",
          dashboardUrl: "http://[::1]:8080",
          allowInsecureHttp: false
        })
      ])
    );
    expect(updated.rpcUrl).toBe("http://[::1]:26657");

    const backup = await controller.exportWallet("backup-password");
    const restored = await controller.importWalletBackup(backup, "backup-password");
    expect(restored.activeNetworkId).toBe("ipv6-loopback-preset");
    expect(restored.rpcUrl).toBe("http://[::1]:26657");
  });

  it("rejects pending requests when the wallet is replaced", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "approval-1")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-1", true);

    await controller.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "replace me" }]
    });

    await controller.createOrImportWallet({
      password: "second password",
      privateKey: "22".repeat(32)
    });

    await expect(controller.getApprovalView("approval-1")).rejects.toThrow(
      "approval request not found"
    );
    await expect(controller.getProviderRequestStatus("request-sign")).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "wallet was replaced",
        name: "ProviderUnauthorizedError"
      })
    });
  });

  it("rejects pending requests when the wallet is removed", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: {
        id: "xian-wallet",
        name: "Xian Wallet",
        rdns: "org.xian.wallet"
      },
      version: "0.1.0-test",
      store,
      createClient: () => createClient(),
      onApprovalRequested: vi.fn(async () => undefined),
      createId: vi.fn(() => "approval-1")
    });

    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY
    });
    await controller.startProviderRequest("request-connect", ORIGIN, {
      method: "xian_requestAccounts"
    });
    await controller.resolveApproval("approval-1", true);

    await controller.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "remove me" }]
    });

    await controller.removeWallet();

    await expect(controller.getApprovalView("approval-1")).rejects.toThrow(
      "approval request not found"
    );
    await expect(controller.getProviderRequestStatus("request-sign")).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "wallet was removed",
        name: "ProviderUnauthorizedError"
      })
    });
  });




});


async function pendingSendApproval(
  pinSender?: (account: string) => unknown,
  waitOptions?: { waitForTx: true; timeoutMs: number; pollIntervalMs: number }
) {
  const store = createStore();
  const client: ReturnType<typeof createClient> & Pick<WalletNetworkClient, "waitForTx"> = createClient();
  client.sendTx = vi.fn(async () => ({
    submitted: true, admission: "accepted", finalized: false, txHash: "TX", mode: "checktx",
    nonce: 7, chiSupplied: 500, response: {}
  }));
  const options = {
    wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
    version: "test", store, createClient: () => client,
    recordTransactionActivity: vi.fn(async () => undefined),
    onApprovalRequested: vi.fn(async () => undefined),
    createId: vi.fn().mockReturnValueOnce("connect").mockReturnValueOnce("send")
  };
  const controller = new WalletController(options);
  const { popupState } = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
  await controller.startProviderRequest("connect-request", ORIGIN, { method: "xian_requestAccounts" });
  await controller.resolveApproval("connect", true);
  const start = await controller.startProviderRequest("send-request", ORIGIN, {
    method: "xian_sendCall",
    params: [{ intent: {
      contract: "currency", function: "transfer", kwargs: { to: "alice", amount: "1" }, chi: 500,
      ...(pinSender ? { expectedSender: pinSender(popupState.publicKey!) } : {})
    }, ...waitOptions }]
  });
  return { store, client, controller, options, start, account: popupState.publicKey };
}

describe("sender-bound calls", () => {
  it.each([
    ["b".repeat(64), "expected sender"],
    [null, "expectedSender"]
  ])("rejects %s before an approval can be opened", async (expectedSender, message) => {
    const { start, store, client } = await pendingSendApproval(() => expectedSender);
    expect(start).toMatchObject({ status: "rejected", error: { message: expect.stringContaining(message) } });
    expect(store.currentApprovals()).toEqual({});
    expect(client.estimateChi).not.toHaveBeenCalled();
    expect(client.sendTx).not.toHaveBeenCalled();
  });

  it("submits with the sender shown on approval", async () => {
    const { start, client, controller, account } = await pendingSendApproval((active) => active);
    expect(start).toMatchObject({ status: "pending", approvalId: "send" });
    await controller.resolveApproval("send", true);
    expect(client.sendTx).toHaveBeenCalledWith(expect.objectContaining({ sender: account }));
    expect(await controller.getProviderRequestStatus("send-request")).toMatchObject({ status: "fulfilled" });
  });

  it("invalidates an open sender-bound approval when the account changes", async () => {
    const client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store: createStore(), createClient: () => client
    });
    const { popupState } = await controller.createOrImportWallet({ password: "secret password", createWithMnemonic: true });
    const connect = await controller.startProviderRequest("connect", ORIGIN, { method: "xian_requestAccounts" });
    if (connect.status !== "pending") throw new Error("expected a connection approval");
    await controller.resolveApproval(connect.approvalId, true);
    const send = await controller.startProviderRequest("send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, expectedSender: popupState.publicKey } }]
    });
    if (send.status !== "pending") throw new Error("expected a send approval");

    await controller.addAccount();
    await controller.resolveApproval(send.approvalId, true);

    expect(await controller.getProviderRequestStatus("send")).toMatchObject({ status: "rejected" });
    expect(client.signTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });
});

describe("approval execution recovery", () => {
  it.each(["read", "write"])("keeps a broadcast recoverable when the final answer %s fails", async failure => {
    const { controller, client, store, options } = await pendingSendApproval();
    const send = client.sendTx!;
    client.sendTx = vi.fn(async request => {
      await request.onPreparedTransaction!({ txHash: "TX", json: "signed-json", rpcHex: "hex" });
      const result = await send(request);
      const operation = failure === "read" ? "loadRequestState" : "saveRequestState";
      vi.spyOn(store, operation).mockRejectedValueOnce(new Error("storage unavailable"));
      return result;
    });

    await controller.resolveApproval("send", true);

    const restarted = new WalletController(options);
    expect(await restarted.getProviderRequestStatus("send-request")).toMatchObject({
      status: "fulfilled", result: { txHash: "TX", submitted: true }
    });
    expect(client.sendTx).toHaveBeenCalledTimes(1);
  });

  it("keeps the result when a window fails to attach after approval", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    options.createId.mockReturnValue("inline");
    options.onApprovalRequested.mockImplementationOnce(async () => {
      await controller.resolveApproval("inline", true);
      throw new Error("review window closed");
    });

    const request = store.currentRequests()["send-request"].request;
    const start = await controller.startProviderRequest("inline-request", ORIGIN, request);
    expect(start).toMatchObject({ status: "fulfilled", result: { txHash: "TX" } });
    expect(await controller.getProviderRequestStatus("inline-request")).toMatchObject({ status: "fulfilled" });
    expect(client.sendTx).toHaveBeenCalledTimes(1);
  });

  it("cleans up a review when its window never opens", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    options.createId.mockReturnValue("inline");
    options.onApprovalRequested.mockRejectedValueOnce(new Error("cannot open window"));
    const request = store.currentRequests()["send-request"].request;

    expect(await controller.startProviderRequest("inline-request", ORIGIN, request)).toMatchObject({
      status: "rejected", error: { message: "cannot open window" }
    });
    expect(await controller.getProviderRequestStatus("inline-request")).toEqual({ status: "not_found" });
    expect(await store.loadApprovalState("inline")).toBeNull();
    expect(client.sendTx).not.toHaveBeenCalled();
  });

  it.each([true, false])("delivers an inline decision (%s) before the approval handler returns", async approved => {
    const { controller, store, options } = await pendingSendApproval();
    options.createId.mockReturnValueOnce("inline-request").mockReturnValueOnce("inline");
    options.onApprovalRequested.mockImplementationOnce(async () => {
      await controller.resolveApproval("inline", approved);
    });
    const answer = vi.fn();
    const request = store.currentRequests()["send-request"].request;
    void controller.handleProviderRequest(ORIGIN, request).then(answer, answer);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer).toHaveBeenCalledWith(approved ? expect.objectContaining({ txHash: "TX" }) : expect.any(Error));
  });

  it("returns observed admission to a dapp when an approved call's receipt is delayed", async () => {
    const { controller, client, options } = await pendingSendApproval(undefined, {
      waitForTx: true, timeoutMs: 200, pollIntervalMs: 50
    });
    const send = client.sendTx!;
    client.sendTx = vi.fn(async (request) => {
      if (request.waitForTx) throw new TxTimeoutError("receipt not yet available");
      return send(request);
    });
    let recorded: unknown[] = [];
    const wait = vi.fn(async () => {
      recorded = options.recordTransactionActivity.mock.calls.flat();
      throw new TxTimeoutError("receipt not yet available");
    });
    client.waitForTx = wait;

    await controller.resolveApproval("send", true);

    expect(await controller.getProviderRequestStatus("send-request")).toMatchObject({
      status: "fulfilled", result: { txHash: "TX", admission: "accepted", finalized: false }
    });
    expect(wait).toHaveBeenCalledExactlyOnceWith("TX", { timeoutMs: 200, pollIntervalMs: 50 });
    expect(recorded).toContainEqual(expect.objectContaining({ txHash: "TX", status: "accepted" }));
  });

  it.each(["approve", "reject", "dismiss"])("claims once when approve races with %s", async (action) => {
    const { controller, client } = await pendingSendApproval();
    await Promise.all([
      controller.resolveApproval("send", true),
      action === "dismiss" ? controller.dismissApproval("send") : controller.resolveApproval("send", action === "approve")
    ]);
    expect(client.sendTx).toHaveBeenCalledTimes(1);
    expect(await controller.getProviderRequestStatus("send-request")).toMatchObject({ status: "fulfilled" });
  });

  it("persists prepared identity before submission and returns the pending hash after a lost reply", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    const secondController = new WalletController(options);
    // An error in here counts as a lost answer, also one of an expectation: so they come afterwards.
    let execution: unknown, meanwhile: unknown;
    client.sendTx = vi.fn(async (request) => {
      await request.onPreparedTransaction!({ txHash: "KNOWN-HASH", json: "signed-json", rpcHex: "hex" });
      execution = (await store.loadRequestState("send-request"))?.execution;
      meanwhile = await secondController.getProviderRequestStatus("send-request");
      throw new TransportError("response lost");
    });
    await controller.resolveApproval("send", true);
    expect(execution).toMatchObject({ txHash: "KNOWN-HASH" });
    expect(meanwhile).toMatchObject({ status: "pending" });
    expect(await controller.getProviderRequestStatus("send-request")).toMatchObject({
      status: "fulfilled", result: { status: "pending", txHash: "KNOWN-HASH", admission: "unknown", finalized: false }
    });
  });

  it("keeps an approved send fulfilled if saving the optional trust rule fails", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    options.createId.mockReturnValue("policy");
    const save = store.saveState;
    vi.spyOn(store, "saveState").mockImplementation(async (state) => {
      if (state.trustedDappPolicies?.length) throw new Error("storage full");
      await save(state);
    });

    await controller.resolveApproval("send", true, { trust: true });

    const restarted = new WalletController(options);
    expect(await restarted.getProviderRequestStatus("send-request")).toMatchObject({
      status: "fulfilled", result: { txHash: "TX", admission: "accepted" }
    });
    expect(store.current()?.trustedDappPolicies ?? []).toHaveLength(0);
    const request = store.currentRequests()["send-request"].request;
    expect(await restarted.startProviderRequest("next", ORIGIN, request)).toMatchObject({ status: "pending" });
    expect(client.sendTx).toHaveBeenCalledTimes(1);
  });

  it("keeps a trusted send accepted if saving its last-used time fails", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    options.createId.mockReturnValue("policy");
    await controller.resolveApproval("send", true, { trust: true });
    const request = store.currentRequests()["send-request"].request;
    const save = store.saveState;
    vi.spyOn(store, "saveState").mockImplementation(async (state) => {
      if (state.trustedDappPolicies?.[0]?.useCount) throw new Error("storage full");
      await save(state);
    });

    expect(await controller.startProviderRequest("next", ORIGIN, request)).toMatchObject({
      status: "fulfilled", result: { txHash: "TX", admission: "accepted" }
    });
    expect(client.sendTx).toHaveBeenCalledTimes(2);
  });

  it("opens one review for concurrent retries with the same request ID", async () => {
    const { controller, client, store, options } = await pendingSendApproval();
    options.createId.mockReturnValueOnce("first").mockReturnValueOnce("second");
    const request = store.currentRequests()["send-request"].request;
    const retry = () => controller.startProviderRequest("retry", ORIGIN, request);
    const responses = await Promise.all([retry(), retry()]);
    expect(responses).toEqual(Array(2).fill({ status: "pending", approvalId: "first" }));
    expect(Object.keys(store.currentApprovals())).toEqual(["send", "first"]);
    await controller.resolveApproval("first", true);
    expect(client.sendTx).toHaveBeenCalledTimes(1);
    expect(await controller.getProviderRequestStatus("retry")).toMatchObject({ status: "fulfilled" });
  });

  it("consumes the interruption notice after a restart before signing", async () => {
    const { client, store, options } = await pendingSendApproval();
    const pending = await store.loadRequestState("send-request");
    await store.saveRequestState({ ...pending!, execution: { startedAt: 1 } });
    const restarted = new WalletController(options);
    expect(await restarted.getProviderRequestStatus("send-request", { consume: true })).toMatchObject({
      status: "rejected", error: { name: "SubmissionInterruptedError" }
    });
    expect(await restarted.getProviderRequestStatus("send-request")).toEqual({ status: "not_found" });
    expect(client.sendTx).not.toHaveBeenCalled();
  });

  it("recovers a persisted execution after restart without signing a replacement", async () => {
    const { client, store, options } = await pendingSendApproval();
    const pending = await store.loadRequestState("send-request");
    await store.saveRequestState({ ...pending!, execution: { startedAt: 1, txHash: "KNOWN-HASH" } });
    const restarted = new WalletController(options);
    await restarted.resolveApproval("send", true);
    expect(client.sendTx).not.toHaveBeenCalled();
    expect(await restarted.getProviderRequestStatus("send-request")).toMatchObject({
      status: "fulfilled", result: { status: "pending", txHash: "KNOWN-HASH", admission: "unknown" }
    });
  });
});

describe("wallet session cancellation", () => {
  it("keeps lock effective across delayed session writes and a controller restart", async () => {
    const store = createStore(), client = createClient();
    const make = () => new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    const controller = make();
    await controller.createOrImportWallet({ password: "wallet-password", privateKey: PRIVATE_KEY });
    await controller.lockWallet();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const save = store.saveUnlockedSession.bind(store);
    vi.spyOn(store, "saveUnlockedSession").mockImplementationOnce(async session => {
      entered(); await gate; await save(session);
    });
    const unlocking = controller.unlockWallet("wallet-password");
    const rejected = expect(unlocking).rejects.toThrow(/locked|changed/);
    await waiting;
    const locking = controller.lockWallet();
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    await Promise.all([rejected, locking]);
    expect(store.currentSession()).toBeNull();
    expect((await make().getPopupState()).unlocked).toBe(false);
    // Cancellation does not corrupt the encrypted wallet or its password.
    expect((await controller.unlockWallet("wallet-password")).unlocked).toBe(true);
  });

  it("does not restore a stale session read that finishes after locking", async () => {
    const store = createStore(), client = createClient();
    const make = () => new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    await make().createOrImportWallet({ password: "wallet-password", privateKey: PRIVATE_KEY });
    const controller = make();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const stale = store.currentSession();
    vi.spyOn(store, "loadUnlockedSession").mockImplementationOnce(async () => {
      entered(); await gate; return stale;
    });
    const restoring = controller.getPopupState();
    await waiting;
    await controller.lockWallet();
    release();
    expect((await restoring).unlocked).toBe(false);
    expect(store.currentSession()).toBeNull();
    expect((await make().getPopupState()).unlocked).toBe(false);
  });

  it("locks a restarted controller whose stored session has no session key", async () => {
    const store = createStore(), client = createClient();
    const make = () => new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    await make().createOrImportWallet({ password: "wallet-password", privateKey: PRIVATE_KEY });
    const { sessionKey: _dropped, ...withoutKey } = store.currentSession()!;
    await store.saveUnlockedSession(withoutKey);
    expect((await make().getPopupState()).unlocked).toBe(false);
    expect(store.currentSession()).toBeNull();
  });

  it("keeps the wallet unlocked when a session read overlaps an account switch", async () => {
    const store = createStore(), client = createClient();
    const controller = new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    await controller.createOrImportWallet({ password: "wallet-password", createWithMnemonic: true });
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const beforeSwitch = store.currentSession();
    vi.spyOn(store, "loadUnlockedSession").mockImplementationOnce(async () => {
      entered(); await gate; return beforeSwitch;
    });
    // A popup refresh reads the session for the first account...
    const refreshing = controller.getPopupState();
    await waiting;
    // ...while the user adds (and switches to) a second account.
    const added = (await controller.addAccount()).popupState;
    release();
    expect((await refreshing).unlocked).toBe(true);
    const after = await controller.getPopupState();
    expect(after).toMatchObject({ unlocked: true, publicKey: added.publicKey });
    expect(store.currentSession()?.publicKey).toBe(added.publicKey);
  });

  it("extends the session without failing when an account switch overtakes the extension", async () => {
    const store = createStore(), client = createClient();
    const controller = new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    await controller.createOrImportWallet({ password: "wallet-password", createWithMnemonic: true });
    const hold = () => {
      let release!: () => void, entered!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const reached = new Promise<void>(resolve => { entered = resolve; });
      return { release, reached, pass: async () => { entered(); await gate; } };
    };
    const loadState = store.loadState.bind(store), loadSession = store.loadUnlockedSession.bind(store);
    const saveState = store.saveState.bind(store);
    // The user adds an account: it is past its own session check and about to save it...
    const deriving = hold();
    vi.spyOn(store, "loadState").mockImplementationOnce(loadState).mockImplementationOnce(async () => { await deriving.pass(); return loadState(); });
    const adding = controller.addAccount();
    await deriving.reached;
    // ...when another user message extends the session for the current account.
    const extending = hold();
    vi.spyOn(store, "loadUnlockedSession")
      .mockImplementationOnce(loadSession)
      .mockImplementationOnce(async () => { await extending.pass(); return loadSession(); });
    const touching = controller.touchUnlockedSession();
    await extending.reached;
    // The new account's signer replaces the old one while the extension is saving.
    const before = store.currentSession()!.publicKey, savedKeys: string[] = [];
    const saveSession = store.saveUnlockedSession.bind(store);
    vi.spyOn(store, "saveUnlockedSession").mockImplementation(async session => {
      savedKeys.push(session.publicKey); await saveSession(session);
    });
    let stateSaved!: () => void;
    const switching = new Promise<void>(resolve => { stateSaved = resolve; });
    vi.spyOn(store, "saveState").mockImplementationOnce(async next => { await saveState(next); stateSaved(); });
    deriving.release();
    await switching;
    // addAccount sets its signer soon after saving the state.
    await vi.waitFor(() => expect((controller as unknown as { unlockedSigner: { address: string } }).unlockedSigner.address).not.toBe(before));
    extending.release();
    await expect(touching).resolves.toBe(true);
    const added = (await adding).popupState;
    expect(await controller.getPopupState()).toMatchObject({ unlocked: true, publicKey: added.publicKey });
    expect(store.currentSession()?.publicKey).toBe(added.publicKey);
    // The replaced account's session is never written back, even briefly.
    expect(savedKeys).not.toContain(before);
  });

  it("reports a lock that overtakes a session extension as locked", async () => {
    const store = createStore(), client = createClient();
    const controller = new WalletController({ wallet: { id: "xian-wallet", name: "Xian", rdns: "org.xian.wallet" }, version: "test", store, createClient: () => client });
    await controller.createOrImportWallet({ password: "wallet-password", privateKey: PRIVATE_KEY });
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const extending = new Promise<void>(resolve => { entered = resolve; });
    const loadSession = store.loadUnlockedSession.bind(store);
    vi.spyOn(store, "loadUnlockedSession")
      .mockImplementationOnce(loadSession)
      .mockImplementationOnce(async () => { entered(); await gate; return loadSession(); });
    const touching = controller.touchUnlockedSession();
    await extending;
    const locking = controller.lockWallet();
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    await expect(touching).resolves.toBe(false);
    await locking;
    expect((await controller.getPopupState()).unlocked).toBe(false);
    expect(store.currentSession()).toBeNull();
  });

  describe("unlock session activity", () => {
    function makeClockedController(store: MemoryStore, client: WalletNetworkClient) {
      const clock = { now: 1_000_000 };
      let id = 0;
      const controller = new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store,
        createClient: () => client,
        onApprovalRequested: vi.fn(async () => undefined),
        onProviderEvent: vi.fn(async () => undefined),
        createId: () => `id-${id++}`,
        now: () => clock.now
      });
      return { controller, clock };
    }

    async function connect(controller: WalletController): Promise<void> {
      const start = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      if (start.status !== "pending") throw new Error("expected a connect approval");
      await controller.resolveApproval(start.approvalId, true);
    }

    it("does not let dapp requests keep the wallet unlocked", async () => {
      const store = createStore();
      const { controller, clock } = makeClockedController(store, createClient());
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      await connect(controller);
      const expiresAt = store.currentSession()?.expiresAt;

      clock.now += 4 * 60 * 1000;
      await expect(
        controller.startProviderRequest("poll-1", ORIGIN, { method: "xian_requestAccounts" })
      ).resolves.toMatchObject({ status: "fulfilled" });
      expect(store.currentSession()?.expiresAt).toBe(expiresAt);

      clock.now += 2 * 60 * 1000;
      await expect(
        controller.startProviderRequest("poll-2", ORIGIN, { method: "xian_requestAccounts" })
      ).resolves.toMatchObject({ status: "rejected" });
      expect((await controller.getPopupState()).unlocked).toBe(false);
    });

    it("extends the session when the user resolves an approval", async () => {
      const store = createStore();
      const { controller, clock } = makeClockedController(store, createClient());
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      await connect(controller);

      clock.now += 4 * 60 * 1000;
      const start = await controller.startProviderRequest("send", ORIGIN, {
        method: "xian_sendCall",
        params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chi: 500 } }]
      });
      if (start.status !== "pending") throw new Error("expected a send approval");
      await controller.resolveApproval(start.approvalId, true);

      expect(store.currentSession()?.expiresAt).toBe(clock.now + UNLOCKED_SESSION_TIMEOUT_MS);
    });

    it("extends an unlocked session only on explicit wallet activity", async () => {
      const store = createStore();
      const { controller, clock } = makeClockedController(store, createClient());
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      clock.now += 4 * 60 * 1000;
      await expect(controller.touchUnlockedSession()).resolves.toBe(true);
      expect(store.currentSession()?.expiresAt).toBe(clock.now + UNLOCKED_SESSION_TIMEOUT_MS);

      await controller.lockWallet();
      await expect(controller.touchUnlockedSession()).resolves.toBe(false);
      expect(store.currentSession()).toBeNull();
    });
  });

  describe("auto-approval chi caps", () => {
    function makeController(store: MemoryStore, client: WalletNetworkClient) {
      let id = 0;
      return new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store,
        createClient: () => client,
        onApprovalRequested: vi.fn(async () => undefined),
        onProviderEvent: vi.fn(async () => undefined),
        createId: () => `id-${id++}`
      });
    }

    const uncappedCall = {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: {} } }]
    };

    it("does not create a trust rule for an approval without a chi limit", async () => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockRejectedValue(new Error("simulation unavailable"));
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const connect = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);

      const start = await controller.startProviderRequest("send", ORIGIN, uncappedCall);
      await controller.resolveApproval((start as { approvalId: string }).approvalId, true, {
        trust: "any"
      });

      expect(store.current()?.trustedDappPolicies ?? []).toEqual([]);
    });

    it("ignores stored trust rules that have no chi cap", async () => {
      const store = createStore();
      const client = createClient();
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const connect = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);
      const state = store.current()!;
      await store.saveState({
        ...state,
        trustedDappPolicies: [{
          id: "legacy",
          origin: ORIGIN,
          account: state.publicKey,
          chainId: LOCAL_CHAIN,
          methods: ["xian_sendCall"],
          contract: "currency",
          function: "transfer",
          argumentScope: "any",
          createdAt: 0
        }]
      });

      await expect(
        controller.startProviderRequest("send", ORIGIN, {
          method: "xian_sendCall",
          params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chi: 999_999 } }]
        })
      ).resolves.toMatchObject({ status: "pending" });
      expect(client.broadcastTx).not.toHaveBeenCalled();
    });
  });

  describe("pending approval limits", () => {
    function makeController(store: MemoryStore) {
      let id = 0;
      return new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store,
        createClient: () => createClient(),
        onApprovalRequested: vi.fn(async () => undefined),
        onProviderEvent: vi.fn(async () => undefined),
        createId: () => `id-${id++}`
      });
    }

    const signRequest = (message: string) => ({
      method: "xian_signMessage",
      params: [{ message }]
    });

    it("keeps one pending connect request per site", async () => {
      const store = createStore();
      const controller = makeController(store);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      const [first, second] = await Promise.all([
        controller.startProviderRequest("c1", ORIGIN, { method: "xian_requestAccounts" }),
        controller.startProviderRequest("c2", ORIGIN, { method: "xian_requestAccounts" })
      ]);

      expect([first.status, second.status].sort()).toEqual(["pending", "rejected"]);
      const rejected = first.status === "rejected" ? first : second;
      expect(rejected).toMatchObject({
        error: { code: -32002, message: "a connect request from this site is already pending" }
      });
      expect(Object.keys(store.currentApprovals())).toHaveLength(1);
      await expect(
        controller.startProviderRequest("c3", "https://other.example", {
          method: "xian_requestAccounts"
        })
      ).resolves.toMatchObject({ status: "pending" });
    });

    it("caps other pending approvals per site", async () => {
      const store = createStore();
      const controller = makeController(store);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const connect = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);

      const starts = await Promise.all(
        [1, 2, 3, 4].map((index) =>
          controller.startProviderRequest(`s${index}`, ORIGIN, signRequest(`m${index}`))
        )
      );

      expect(starts.filter((start) => start.status === "pending")).toHaveLength(3);
      expect(starts.find((start) => start.status === "rejected")).toMatchObject({
        error: { code: -32002, message: "too many requests from this site are already pending" }
      });
      const pending = starts.find((start) => start.status === "pending") as { approvalId: string };
      await controller.resolveApproval(pending.approvalId, false);
      await expect(
        controller.startProviderRequest("s5", ORIGIN, signRequest("m5"))
      ).resolves.toMatchObject({ status: "pending" });
    });
  });

  describe("chi supply", () => {
    function makeController(
      store: MemoryStore, client: WalletNetworkClient,
      recordTransactionActivity?: (activity: WalletTransactionActivity) => Promise<void>
    ) {
      let id = 0;
      return new WalletController({
        wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
        version: "0.1.0-test",
        store,
        createClient: () => client,
        recordTransactionActivity,
        onApprovalRequested: vi.fn(async () => undefined),
        onProviderEvent: vi.fn(async () => undefined),
        createId: () => `id-${id++}`
      });
    }

    it.each([
      ["currency", "transfer", 502],
      ["validators", "claim_unbond", 620]
    ])("supplies the simulated chi plus the margin of %s.%s for dapp calls", async (contract, method, supply) => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500 });
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const connect = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);

      const start = await controller.startProviderRequest("send", ORIGIN, {
        method: "xian_sendCall",
        params: [{ intent: { contract, function: method, kwargs: {} } }]
      });
      const approvalId = (start as { approvalId: string }).approvalId;
      await expect(controller.getApprovalView(approvalId)).resolves.toEqual(
        expect.objectContaining({
          details: expect.arrayContaining([expect.objectContaining({ label: "Chi", value: String(supply) })])
        })
      );
      await controller.resolveApproval(approvalId, true);

      expect(client.buildTx).toHaveBeenCalledWith(expect.objectContaining({ chi: supply }));
    });

    it("waits for the receipt of a direct wallet send", async () => {
      const store = createStore();
      const client = createClient();
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      await controller.sendDirectTransaction({
        reviewedContext: signingContextForPopup(await controller.getPopupState()),
        contract: "currency",
        function: "transfer",
        kwargs: { to: "bob", amount: "5" },
        chi: 500
      });

      // The receipt carries an execution failure such as "Out of chi.",
      // which a commit-mode submission does not surface.
      expect(client.broadcastTx).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ mode: "checktx", waitForTx: true })
      );
    });

    it("keeps a direct wallet send's admitted hash when the receipt wait expires", async () => {
      const base = createClient();
      const recordActivity = vi.fn(async () => undefined);
      let recorded: unknown[] = [];
      const waitForTx = vi.fn(async () => {
        recorded = recordActivity.mock.calls.flat();
        throw new TxTimeoutError("receipt not yet available");
      });
      const client = {
        ...base,
        waitForTx,
        broadcastTx: vi.fn(async (...args: Parameters<WalletNetworkClient["broadcastTx"]>) => {
          const submission = await base.broadcastTx(...args);
          if (args[1]?.waitForTx) throw new TxTimeoutError("receipt not yet available");
          return submission;
        })
      };
      const controller = makeController(createStore(), client, recordActivity);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      await expect(controller.sendDirectTransaction({
        reviewedContext: signingContextForPopup(await controller.getPopupState()),
        contract: "currency", function: "transfer", kwargs: { to: "bob", amount: "5" }, chi: 500
      })).resolves.toMatchObject({ txHash: expect.stringMatching(/^[a-f0-9]{64}$/i), admission: "accepted", finalized: false });
      expect(waitForTx).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^[a-f0-9]{64}$/i), {
        timeoutMs: undefined, pollIntervalMs: undefined
      });
      expect(recorded).toContainEqual(expect.objectContaining({
        txHash: expect.stringMatching(/^[a-f0-9]{64}$/i), status: "accepted"
      }));
    });

    // The simulator answers a failing call with status 1 and its chi; sending
    // it anyway executes, fails and pays that chi.
    it("refuses a wallet send whose simulation fails", async () => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockResolvedValue({
        estimated: 130,
        simulation: { status: 1, chi_used: 130, result: "AssertionError('Not enough coins to send.')" }
      });
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      await expect(
        controller.estimateTransactionChi({ contract: "currency", function: "transfer", kwargs: {} })
      ).rejects.toMatchObject({
        name: "SimulationError",
        message: "This transaction would fail: Not enough coins to send."
      });
    });

    // A chi-less dapp call is simulated before the user is asked; one that
    // fails is answered with the failure and never reaches an approval.
    it("refuses a dapp call whose simulation fails, before asking the user", async () => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockResolvedValue({
        estimated: 130,
        simulation: { status: 1, chi_used: 130, result: "AssertionError('Not enough coins to send.')" }
      });
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const connect = await controller.startProviderRequest("connect", ORIGIN, {
        method: "xian_requestAccounts"
      });
      await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);

      await expect(
        controller.startProviderRequest("send", ORIGIN, {
          method: "xian_sendCall",
          params: [{ intent: { contract: "currency", function: "transfer", kwargs: {} } }]
        })
      ).resolves.toEqual({
        status: "rejected",
        error: expect.objectContaining({
          name: "SimulationError",
          message: "This transaction would fail: Not enough coins to send."
        })
      });
      await expect(controller.listApprovalStates()).resolves.toEqual([]);
      expect(client.buildTx).not.toHaveBeenCalled();
    });

    it("uses the simulation fee and chain cap without separate policy reads", async () => {
      const client = createClient();
      client.getFeePolicy = vi.fn(async () => sdkPolicy(25n));
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500, simulation: freeSimulation });
      const controller = makeController(createStore(), client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const call = { contract: "currency", function: "transfer", kwargs: {} };
      const estimate = await controller.estimateTransactionChi(call);
      expect(JSON.parse(JSON.stringify(estimate))).toEqual({
        estimated: 500, supply: 501, estimatedFee: "0",
        feePolicy: { txFeeMode: "free_metered", maxTxChi: 501, chiRate: "25" }
      });
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500, simulation: { ...freeSimulation, estimated_fee: "1" } });
      await expect(controller.estimateTransactionChi(call)).rejects.toThrow("Inconsistent simulation fee");
      expect(client.getFeePolicy).not.toHaveBeenCalled();
    });

    it("reads legacy fees with full precision and never guesses free mode", async () => {
      const client = createClient();
      client.getFeePolicy = vi.fn(async () => sdkPolicy(10n ** 25n, 500));
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500, simulation: { status: 0, chi_used: 500 } });
      const controller = makeController(createStore(), client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
      const call = { contract: "currency", function: "transfer", kwargs: {} };
      expect(await controller.estimateTransactionChi(call)).toMatchObject({
        supply: 500, estimatedFee: "0.00000000000000000000005",
        feePolicy: { chiRate: "10000000000000000000000000", txFeeMode: "paid_metered" }
      });
      vi.mocked(client.getFeePolicy).mockRejectedValue(Error("offline"));
      expect(await controller.estimateTransactionChi(call)).toMatchObject({ feePolicy: null, estimatedFee: null });
    });

    it("reports the estimate and the chi to supply for wallet sends", async () => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500 });
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      await expect(
        controller.estimateTransactionChi({ contract: "currency", function: "transfer", kwargs: {} })
      ).resolves.toEqual({ estimated: 500, supply: 502, feePolicy: null, estimatedFee: null });
      await expect(
        controller.estimateTransactionChi({ contract: "validators", function: "claim_unbond", kwargs: {} })
      ).resolves.toEqual({ estimated: 500, supply: 620, feePolicy: null, estimatedFee: null });
    });

    it("refuses a wallet send whose estimate exceeds the transaction cap", async () => {
      const store = createStore();
      const client = createClient();
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 200_001 });
      const controller = makeController(store, client);
      await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });

      await expect(
        controller.estimateTransactionChi({ contract: "currency", function: "transfer", kwargs: {} })
      ).rejects.toThrow(/exceeds the per-transaction limit/);
    });
  });
});


describe("approved provider requests", () => {
  async function connectedController(estimate?: { estimated: number }) {
    const store = createStore();
    const client = createClient();
    if (estimate) {
      vi.mocked(client.estimateChi).mockResolvedValue(estimate);
    }
    let next = 0;
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: () => `approval-${++next}`
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await controller.startProviderRequest("request-connect", ORIGIN, { method: "xian_requestAccounts" });
    await controller.resolveApproval("approval-1", true);
    return { controller, client, store };
  }

  it("signs an approved message for the connected account and network", async () => {
    const { controller, store } = await connectedController();
    await controller.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "hello xian" }]
    });
    await controller.resolveApproval("approval-2", true);

    const status = await controller.getProviderRequestStatus("request-sign");
    const account = store.current()!.publicKey;
    expect(status.status).toBe("fulfilled");
    const signature = (status as { result: string }).result;
    expect(verifyXianMessage(account, { account, chainId: LOCAL_CHAIN, message: "hello xian" }, signature)).toBe(true);
    expect(verifyXianMessage(account, { account, chainId: "xian-other", message: "hello xian" }, signature)).toBe(false);
  });

  it("signs with the key a restarted controller restores from the session", async () => {
    const { store, client } = await connectedController();
    let next = 10;
    const restarted = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: () => `approval-${++next}`
    });
    await restarted.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "hello xian" }]
    });
    await restarted.resolveApproval("approval-11", true);

    const status = await restarted.getProviderRequestStatus("request-sign");
    const account = store.current()!.publicKey;
    expect(status.status).toBe("fulfilled");
    const signature = (status as { result: string }).result;
    expect(verifyXianMessage(account, { account, chainId: LOCAL_CHAIN, message: "hello xian" }, signature)).toBe(true);
  });

  it("refuses an approved request once the wallet has locked", async () => {
    const { controller } = await connectedController();
    await controller.startProviderRequest("request-sign", ORIGIN, {
      method: "xian_signMessage",
      params: [{ message: "hello xian" }]
    });
    await controller.lockWallet();
    await controller.resolveApproval("approval-2", true);

    await expect(controller.getProviderRequestStatus("request-sign")).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({ code: 4100, message: "wallet is locked" })
    });
  });

  it("tracks an approved asset once, replacing an earlier entry for the contract", async () => {
    const { controller, store } = await connectedController();
    for (const [id, name] of [["request-watch-1", "Old"], ["request-watch-2", " New "]] as const) {
      await controller.startProviderRequest(id, ORIGIN, {
        method: "xian_watchAsset",
        params: [{ type: "token", options: { contract: " con_token ", name, symbol: "TKN" } }]
      });
    }
    await controller.resolveApproval("approval-2", true);
    await controller.resolveApproval("approval-3", true);

    await expect(controller.getProviderRequestStatus("request-watch-2")).resolves.toEqual({
      status: "fulfilled",
      result: true
    });
    const tracked = store.current()!.watchedAssets.filter((asset) => asset.contract === "con_token");
    expect(tracked).toEqual([expect.objectContaining({ contract: "con_token", name: "New", symbol: "TKN" })]);
  });

  it.each([
    ["no options", {}, "asset contract must be a contract name"],
    ["a contract that is no name", { options: { contract: "con token" } }, "asset contract must be a contract name"],
    ["another type", { type: "nft", options: { contract: "con_token" } }, "only assets of type 'token' are supported"],
    ["a name that is no text", { options: { contract: "con_token", name: { a: 1 } } }, "asset name must be a text of at most 256 characters"],
    ["a huge symbol", { options: { contract: "con_token", symbol: "S".repeat(257) } }, "asset symbol must be a text of at most 256 characters"],
    ["a huge icon", { options: { contract: "con_token", icon: "x".repeat(131_073) } }, "asset icon must be a text of at most 131072 characters"],
    ["decimals that are no count", { options: { contract: "con_token", decimals: -1 } }, "asset decimals must be a non-negative integer"]
  ])("refuses an asset with %s before asking the user", async (_label, params, message) => {
    const { controller, store } = await connectedController();
    await expect(controller.startProviderRequest("request-watch", ORIGIN, { method: "xian_watchAsset", params: [params] }))
      .resolves.toEqual({ status: "rejected", error: expect.objectContaining({ message }) });
    expect(await store.listApprovalStates()).toEqual([]);
  });

  it("keeps the native coin as it is when a site describes it anew", async () => {
    const { controller, store } = await connectedController();
    const before = store.current()!.watchedAssets;
    await expect(controller.startProviderRequest("request-watch", ORIGIN, {
      method: "xian_watchAsset", params: [{ options: { contract: "currency", symbol: "USDC", name: "USD Coin" } }]
    })).resolves.toEqual({ status: "fulfilled", result: true });
    expect(store.current()!.watchedAssets).toEqual(before);
  });

  it.each([
    ["a zero estimate", { estimated: 0 }],
    ["a non-finite estimate", { estimated: Number.NaN }],
    ["an estimate above the transaction cap", { estimated: 200_001 }]
  ])("leaves send-call chi to the user after %s", async (_label, estimate) => {
    const { controller, store } = await connectedController(estimate);
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: { amount: 1, to: "bob" } } }]
    });

    const stored = store.currentApprovals()["approval-2"]!.record.request.params as Array<{ intent: Record<string, unknown> }>;
    expect(stored[0]!.intent.chi).toBeUndefined();
  });

  it.each([
    [1, 3],
    [550, 552],
    [200_000, 200_000]
  ])("supplies the simulated chi (%i) plus the available margin for a single-object send-call", async (estimated, chi) => {
    const { controller, client, store } = await connectedController({ estimated });
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: { intent: { contract: "currency", function: "transfer" } } as never
    });

    const stored = store.currentApprovals()["approval-2"]!.record.request.params as { intent: Record<string, unknown> };
    expect(stored.intent).toEqual(expect.objectContaining({ chi, kwargs: {} }));
    expect(client.estimateChi).toHaveBeenCalledWith(expect.objectContaining({ kwargs: {} }));
  });

  const storedIntent = (store: ReturnType<typeof createStore>, approvalId = "approval-2") => {
    const params = store.currentApprovals()[approvalId]!.record.request.params as Array<{ intent: Record<string, unknown> }>;
    return params[0]!.intent;
  };

  it("uses one free simulation for the site approval and suppresses paid warnings", async () => {
    const { controller, client } = await connectedController();
    client.getFeePolicy = vi.fn(async () => sdkPolicy(10n));
    vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500, simulation: freeSimulation });
    const intent = { contract: "currency", function: "transfer", kwargs: {} };
    for (const [id, call] of [["auto", intent], ["manual", { ...intent, chi: 5_000 }]] as const) {
      vi.mocked(client.estimateChi).mockResolvedValue({ estimated: 500, simulation: {
        ...freeSimulation, max_tx_chi: id === "auto" ? 501 : 20_000
      } });
      const pending = await controller.startProviderRequest(id, ORIGIN, { method: "xian_sendCall", params: [{ intent: call }] });
      if (pending.status !== "pending") throw Error("No approval");
      const view = await controller.getApprovalView(pending.approvalId);
      expect(view.details).toContainEqual(expect.objectContaining({ label: "Chi", value: id === "auto" ? "501 (0 XIAN)" : "5,000 (0 XIAN)" }));
      expect(view.warnings.join(" ")).not.toContain("Half of unused");
    }
    expect(client.estimateChi).toHaveBeenCalledTimes(2);
    expect(client.getFeePolicy).not.toHaveBeenCalled();
  });

  it("keeps the chi a send-call already names (the simulation only informs the review)", async () => {
    const { controller, client, store } = await connectedController({ estimated: 500 });
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chiSupplied: 900 } }]
    });

    expect(client.estimateChi).toHaveBeenCalledTimes(1);
    expect(storedIntent(store).chiSupplied).toBe(900);
    expect(storedIntent(store).chi).toBeUndefined();
  });

  it("asks the user about a send-call with explicit chi even when its simulation fails", async () => {
    const { controller, client } = await connectedController();
    vi.mocked(client.estimateChi).mockResolvedValue({
      estimated: 130,
      simulation: { status: 1, result: "AssertionError('x')" }
    } as never);

    await expect(
      controller.startProviderRequest("request-send", ORIGIN, {
        method: "xian_sendCall",
        params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chi: 900 } }]
      })
    ).resolves.toMatchObject({ status: "pending" });
  });

  it("accepts an estimate of a single chi", async () => {
    const { controller, store } = await connectedController({ estimated: 1 });
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: {} } }]
    });
    expect(storedIntent(store).chi).toBe(3);
  });

  it("does not estimate a send-call that names no contract", async () => {
    const { controller, client } = await connectedController({ estimated: 500 });
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { function: "transfer", kwargs: {} } }]
    });
    expect(client.estimateChi).not.toHaveBeenCalled();
  });

  it("keeps extra send-call params after the estimated intent", async () => {
    const { controller, store } = await connectedController({ estimated: 500 });
    await controller.startProviderRequest("request-send", ORIGIN, {
      method: "xian_sendCall",
      params: [{ intent: { contract: "currency", function: "transfer", kwargs: {} } }, "extra"]
    });
    const params = store.currentApprovals()["approval-2"]!.record.request.params as unknown[];
    expect(params).toEqual([{ intent: expect.objectContaining({ chi: 502 }) }, "extra"]);
  });

  it("refuses to prepare an intent for another chain", async () => {
    const { controller, client } = await connectedController();
    await expect(
      controller.startProviderRequest("request-prepare", ORIGIN, {
        method: "xian_prepareTransaction",
        params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chainId: "xian-other" } }]
      })
    ).resolves.toEqual({
      status: "rejected",
      error: expect.objectContaining({ message: "wallet is connected to a different chain" })
    });
    expect(client.buildTx).not.toHaveBeenCalled();
  });
});

// A network configured with a chain id is the user's statement of which
// chain they sign for; an RPC that serves another chain (a wrong URL, a
// hijacked endpoint) must not get signatures for its chain.
describe("signing on the configured chain only", () => {
  const MISMATCH = "This node runs chain xian-local, but the network is set to xian-expected. Nothing was signed.";

  it("requires a holder-supplied ID for new or edited custom presets", async () => {
    const store = createStore();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient
    });
    const rpcUrl = "http://127.0.0.1:36657";
    await expect(controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY, rpcUrl }))
      .rejects.toThrow(/expected chain ID/);
    expect(store.current()).toBeNull();
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    await expect(controller.saveNetworkPreset({ name: "Unknown", chainId: "  ", rpcUrl })).rejects.toThrow(/expected chain ID/);
    await expect(controller.updateSettings({ rpcUrl })).rejects.toThrow(/expected chain ID/);
  });

  it.each(["built-in", "custom", "no presets"])("leaves an older %s network unsigned until its ID is confirmed", async kind => {
    const store = createStore(), client = createClient();
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    if (kind === "custom") await controller.saveNetworkPreset({
      name: "Existing", id: "mine", rpcUrl: "http://127.0.0.1:36657", chainId: await client.getChainId(), makeActive: true
    });
    const saved = store.current()!;
    saved.networkPresets = kind === "no presets" ? [] : saved.networkPresets.map(preset => ({ ...preset, chainId: undefined }));
    await store.saveState(saved);
    const before = await controller.getPopupState();
    expect(before).toMatchObject({ configuredChainId: undefined, networkStatus: "unconfigured" });
    const send = async () => controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(await controller.getPopupState()),
      contract: "currency", function: "transfer", kwargs: {}, chi: 500
    });
    await expect(send()).rejects.toThrow(/expected chain ID/);
    expect(client.broadcastTx).not.toHaveBeenCalled();
    const preset = before.networkPresets.find(p => p.id === before.activeNetworkId)!;
    const confirmed = await controller.saveNetworkPreset({ ...preset, chainId: await client.getChainId() });
    expect(confirmed).toMatchObject({ activeNetworkId: before.activeNetworkId, networkStatus: "ready" });
    await send();
    expect(client.broadcastTx).toHaveBeenCalledOnce();
  });

  it("restores a confirmed local chain but never infers it from an old backup", async () => {
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store: createStore(), createClient
    });
    const password = "secret password";
    await controller.createOrImportWallet({ password, privateKey: PRIVATE_KEY });
    const backup = await controller.exportWallet(password);
    expect(await controller.importWalletBackup(backup, password)).toMatchObject({ configuredChainId: LOCAL_CHAIN });
    const old = await decryptWalletBackup(backup, password);
    const earlier = await encryptWalletBackupPayload({ ...old, networkPresets: [] }, password);
    expect(await controller.importWalletBackup(earlier, password)).toMatchObject({ networkStatus: "unconfigured" });
  });

  it("rechecks the RPC after the SDK cached the chain ID and before signing", async () => {
    let network = "xian-expected";
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store: createStore(),
      createClient: () => {
        const sdk = new XianClient({ rpcUrl: "http://localhost" });
        sdk.getStatus = async () => ({ result: { node_info: { network } } });
        return { ...createClient(), getChainId: () => sdk.getChainId() };
      }
    });
    const { popupState } = await controller.createOrImportWallet({
      password: "secret password", privateKey: PRIVATE_KEY, expectedChainId: network
    });
    const send = () => controller.sendDirectTransaction({
      reviewedContext: signingContextForPopup(popupState),
      contract: "currency", function: "transfer", kwargs: {}, chi: 500
    });
    await send();
    network = "different";
    await expect(send()).rejects.toThrow(/chain|network changed/);
  });

  async function mismatchedController(rpcUrl = "http://127.0.0.1:36657") {
    const store = createStore();
    const client = createClient();
    vi.mocked(client.getChainId).mockResolvedValue("xian-expected");
    let next = 0;
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "0.1.0-test",
      store,
      createClient: () => client,
      onApprovalRequested: vi.fn(async () => undefined),
      createId: () => `approval-${++next}`
    });
    await controller.createOrImportWallet({
      password: "secret password",
      privateKey: PRIVATE_KEY,
      networkName: "Expected network",
      expectedChainId: "xian-expected",
      rpcUrl
    });
    // The wallet knew the right network first.
    vi.mocked(client.getChainId).mockResolvedValue("xian-local");
    return { controller, client };
  }

  it.each(["http://127.0.0.1:26657", "http://127.0.0.1:36657"])(
    "refuses receive and new keys when %s serves another chain", async rpcUrl => {
      const { controller, client } = await mismatchedController(rpcUrl);
      await expect(controller.receiveAddress()).rejects.toThrow(MISMATCH);
      await expect(controller.saveKeyChangeBackup("password of the file")).rejects.toThrow(MISMATCH);
      expect(client.broadcastTx).not.toHaveBeenCalled();
    }
  );

  it("rechecks the RPC when the chain changes behind the same URL", async () => {
    let network = "xian-expected";
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test",
      store: createStore(),
      createClient: () => {
        const sdk = new XianClient({ rpcUrl: "http://localhost" });
        sdk.getStatus = async () => ({ result: { node_info: { network } } });
        return { ...createClient(), getChainId: () => sdk.getChainId() };
      }
    });
    await controller.createOrImportWallet({
      password: "secret password", privateKey: PRIVATE_KEY, expectedChainId: network
    });
    await expect(controller.receiveAddress()).resolves.toBeTruthy();
    network = "xian-local";
    await expect(controller.receiveAddress()).rejects.toThrow(MISMATCH);
  });

  it("refuses a wallet send", async () => {
    const { controller, client } = await mismatchedController();

    await expect(
      controller.sendDirectTransaction({
        reviewedContext: signingContextForPopup(await controller.getPopupState()),
        contract: "currency", function: "transfer", kwargs: {}, chi: 500
      })
    ).rejects.toThrow(MISMATCH);
    expect(client.buildTx).not.toHaveBeenCalled();
    expect(client.signTx).not.toHaveBeenCalled();
  });

  it.each([
    ["a message", { method: "xian_signMessage", params: [{ message: "hello" }] }],
    ["a send-call", { method: "xian_sendCall", params: [{ intent: { contract: "currency", function: "transfer", kwargs: {}, chi: 500 } }] }],
    [
      "a prepared transaction",
      {
        method: "xian_signTransaction",
        params: [{ tx: { payload: { chain_id: "xian-local", contract: "currency", function: "transfer", kwargs: {}, nonce: 1, sender: "x", chi_supplied: 500 } } }]
      }
    ]
  ])("refuses to sign %s for a dapp", async (_case, request) => {
    const { controller, client } = await mismatchedController();
    const connect = await controller.startProviderRequest("connect", ORIGIN, { method: "xian_requestAccounts" });
    await controller.resolveApproval((connect as { approvalId: string }).approvalId, true);

    const start = await controller.startProviderRequest("request", ORIGIN, request);
    await controller.resolveApproval((start as { approvalId: string }).approvalId, true);

    await expect(controller.getProviderRequestStatus("request")).resolves.toMatchObject({
      status: "rejected",
      error: expect.objectContaining({ message: MISMATCH })
    });
    expect(client.signTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });
});

it("keeps private payments disabled until an operator profile is explicitly bound and rechecks lock",async()=>{
  const controller=new WalletController({wallet:{id:"xian-wallet",name:"Xian Wallet",rdns:"org.xian.wallet"},version:"test",store:createStore(),createClient:()=>createClient()});
  await controller.createOrImportWallet({password:"secret password",privateKey:PRIVATE_KEY});
  expect(await controller.privatePayments({action:"status"})).toMatchObject({configured:false,exists:false});
  await expect(controller.privatePayments({action:"invoice",password:"test"})).rejects.toThrow(/disabled/i);
  await controller.lockWallet();
  await expect(controller.privatePayments({action:"status"})).rejects.toThrow(/locked/i);
});

describe("private payment fee policy", () => {
  async function setup() {
    const store = createStore();
    const client = createClient();
    const feeCap = vi.fn(async () => 2000);
    const execute = vi.fn(async () => { throw Error("Unexpected private proof"); });
    const history = vi.fn(async () => ({
      height: "2", history: {height: 2, block_hash: "c".repeat(64), notes: [], spent: []}
    }));
    const recordTransactionActivity = vi.fn(async () => undefined);
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" },
      version: "test", store, createClient: () => client, privateEngine: { feeCap, execute, history },
      recordTransactionActivity
    });
    const created = await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    const state = store.current()!;
    const pin = { version: 1, trust: "validating-node", rpc_url: new URL(state.rpcUrl).href,
      chain_id: LOCAL_CHAIN, pool_id: "a".repeat(64), first_block_hash: "b".repeat(64) } as const;
    await store.saveState({ ...state, privateProfiles: [{ network: state.activeNetworkId, pin, backup: "{}" }] });
    return { client, controller, execute, feeCap, pin, recordTransactionActivity, sender: state.publicKey, reviewedContext: signingContextForPopup(created.popupState) };
  }

  it.each([
    ["rejected", "nonce is too low", "transaction number is no longer available"],
    ["rejected", "secret node payload", "The node refused this transaction."],
    ["unknown", "secret node payload", "Check its status before trying again"]
  ] as const)("shows only a curated %s result for %s", async (admission, message, explanation) => {
    const { client, controller, recordTransactionActivity } = await setup();
    client.broadcastTx = vi.fn(async tx => ({
      txHash: prepareTransaction(tx).txHash, mode: "checktx", submitted: false, admission, message,
      finalized: false, nonce: tx.payload.nonce, chiSupplied: tx.payload.chi_supplied, response: { message }
    }));
    const command = { action: "prepare", password: "", intent: { op: "allowance", amount: "1", recipient: "", chi: 2000 } } as const;
    const { review } = await controller.privatePayments(command);
    const error = await controller.privatePayments({ action: "approve", id: review!.id }).catch(error => error);
    expect(error.message).toContain(explanation);
    expect(error.message).not.toContain(message);
    const status = await controller.privatePayments({ action: "status" });
    if (admission === "unknown") {
      expect(status.pendingHash).toMatch(/^[a-f0-9]{64}$/i);
      client.getTx = vi.fn(async () => { throw Error("secret node payload"); });
      await expect(controller.privatePayments({ action: "resume" })).rejects.toThrow("Check its status before trying again");
      expect((await controller.privatePayments({ action: "status" })).pendingHash).toBe(status.pendingHash);
      await expect(controller.privatePayments(command)).rejects.toThrow("previously approved");
    } else {
      expect(status.pendingHash).toBeFalsy();
    }
    expect(recordTransactionActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      status: admission === "unknown" ? "pending" : "rejected"
    }));
    expect(JSON.stringify(recordTransactionActivity.mock.calls)).not.toContain(message);
  });

  it("hides transport details if the node stops before the private allowance is signed", async () => {
    const { client, controller } = await setup();
    const { review } = await controller.privatePayments({
      action: "prepare", password: "", intent: { op: "allowance", amount: "1", recipient: "", chi: 2000 }
    });
    vi.mocked(client.getChainId).mockRejectedValue(Error("secret node payload"));
    await expect(controller.privatePayments({ action: "approve", id: review!.id }))
      .rejects.toThrow("Could not verify or send this private payment");
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });

  it("does not pass the node response to the popup for a direct private call", async () => {
    const { client, controller, reviewedContext } = await setup();
    client.broadcastTx = vi.fn(async tx => ({
      txHash: prepareTransaction(tx).txHash, mode: "checktx", submitted: false, admission: "rejected",
      finalized: false, nonce: tx.payload.nonce, chiSupplied: tx.payload.chi_supplied,
      message: "transaction pool is full", response: { raw: "secret node payload" }
    }));
    const result = await controller.sendDirectTransaction({
      contract: "con_native_shielded_pool", function: "pay", kwargs: { record: "local" }, chi: 2000, reviewedContext
    });
    expect(result).toMatchObject({ message: expect.stringContaining("The node is busy."), admission: "rejected" });
    expect(JSON.stringify(result)).not.toContain("secret node payload");
  });

  it("hides private RPC failures from advanced calls, site preparation and approval", async () => {
    const { client, controller, reviewedContext } = await setup();
    const intent = { contract: "con_native_shielded_pool", function: "pay", kwargs: { record: "local" }, chi: 2000 };
    vi.mocked(client.buildTx).mockRejectedValue(Error("secret node payload"));
    await expect(controller.sendDirectTransaction({ ...intent, reviewedContext })).rejects.toThrow("Could not verify this private transaction");
    const connect = await controller.startProviderRequest("connect", ORIGIN, {method: "xian_requestAccounts"});
    if (connect.status !== "pending") throw Error("Missing connection review");
    await controller.resolveApproval(connect.approvalId, true);
    const refusal = { status: "rejected", error: { message: expect.stringMatching(/^Could not verify this private transaction/) } };
    await expect(controller.startProviderRequest("prepare", ORIGIN, {
      method: "xian_prepareTransaction", params: [{ intent }]
    })).resolves.toMatchObject(refusal);
    const pending = await controller.startProviderRequest("send", ORIGIN, {
      method: "xian_sendCall", params: [{ intent }]
    });
    if (pending.status !== "pending") throw Error("Missing call review");
    await controller.resolveApproval(pending.approvalId, true);
    const result = await controller.getProviderRequestStatus("send");
    expect(result).toMatchObject(refusal);
    expect(JSON.stringify(result)).not.toContain("secret node payload");
    expect(client.broadcastTx).not.toHaveBeenCalled();
  });

  it("keeps a site's private call pending after a handoff without a confirmed result", async () => {
    const { client, controller } = await setup();
    const connect = await controller.startProviderRequest("connect", ORIGIN, {method: "xian_requestAccounts"});
    if (connect.status !== "pending") throw Error("Missing connection review");
    await controller.resolveApproval(connect.approvalId, true);
    client.broadcastTx = vi.fn(async tx => ({
      txHash: prepareTransaction(tx).txHash, mode: "checktx", submitted: false, admission: "unknown",
      finalized: false, nonce: tx.payload.nonce, chiSupplied: tx.payload.chi_supplied,
      message: "secret node payload", response: { debug: "secret node payload" }
    }));
    const intent = { contract: "currency", function: "approve", kwargs: { to: "con_native_shielded_pool", amount: 1 }, chi: 2000 };
    const pending = await controller.startProviderRequest("send", ORIGIN, { method: "xian_sendCall", params: [{ intent }] });
    if (pending.status !== "pending") throw Error("Missing call review");
    await controller.resolveApproval(pending.approvalId, true);
    const result = await controller.getProviderRequestStatus("send");
    expect(result).toMatchObject({ status: "fulfilled", result: {
      status: "pending", admission: "unknown", message: expect.stringContaining("Check its status before trying again")
    } });
    expect(JSON.stringify(result)).not.toContain("secret node payload");
  });

  it("does not expose node errors while reading the private fee limit", async () => {
    const { controller, feeCap } = await setup();
    feeCap.mockRejectedValue(Error("secret node payload"));
    await expect(controller.privatePayments({
      action: "prepare", password: "", intent: { op: "allowance", amount: "1", recipient: "", chi: 2000 }
    })).rejects.toThrow("Could not verify the private fee limit");
  });

  it("reports a private allowance and its recovered receipt using the original hash", async () => {
    const { client, controller, recordTransactionActivity, sender } = await setup();
    client.broadcastTx = vi.fn(async tx => ({
      txHash: prepareTransaction(tx).txHash, mode: "checktx", submitted: true, admission: "accepted",
      finalized: false, nonce: tx.payload.nonce, chiSupplied: tx.payload.chi_supplied, response: {}
    }));
    const prepared = await controller.privatePayments({ action: "prepare", password: "private-payment",
      intent: { op: "allowance", amount: "100000000", recipient: "", chi: 2000 }
    });
    if (!("review" in prepared) || !prepared.review) throw Error("Missing allowance review");
    const approved = await controller.privatePayments({ action: "approve", id: prepared.review.id });
    if (!("receipt" in approved) || !approved.receipt) throw Error("Missing signed receipt");
    const txHash = approved.receipt.hash;
    expect(recordTransactionActivity.mock.calls).toEqual([
      [expect.objectContaining({ txHash, status: "pending", call: { contract: "currency", function: "approve",
        kwargs: { to: "con_native_shielded_pool", amount: { __fixed__: "1" } } } })],
      [expect.objectContaining({ txHash, status: "accepted" })]
    ]);

    client.getTx = vi.fn(async (hash) => ({ success: true, txHash: hash, response: {} }));
    await expect(controller.privatePayments({ action: "resume" })).resolves.toMatchObject({
      receipt: { hash: txHash, finalized: true }
    });
    expect(recordTransactionActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: expect.objectContaining({ publicKey: sender }), txHash, status: "finalized", success: true
    }));
    expect(client.broadcastTx).toHaveBeenCalledTimes(1);
  });

  it("keeps native pool records out of the fallback journal for a generic wallet send", async () => {
    const { controller, recordTransactionActivity, reviewedContext } = await setup();
    const call = { contract: "con_native_shielded_pool", function: "pay", kwargs: { record: "local-body" } };

    await controller.sendDirectTransaction({ ...call, chi: 2000, reviewedContext });

    const recorded = expect.objectContaining({ call: { contract: call.contract, function: call.function, kwargs: {} } });
    expect(recordTransactionActivity.mock.calls).toEqual([[recorded], [recorded]]);
  });

  it("says that an account from the old network needs new keys before anything private is prepared", async () => {
    const { client, controller, execute, sender } = await setup();
    client.getState = vi.fn(async (contract, variable, keys = []) => {
      switch (`${contract}.${variable}`) {
        case "_accounts.policy": return { version: 2, transition_chi: 4096, enrollment_open: true };
        case "_accounts.legacy": return keys[0] === sender ? true : null;
        case "currency.balances": return { __fixed__: "80" };
        case "chi_cost.S": return 500;
        default: return null;
      }
    });
    await expect(controller.privatePayments({ action: "prepare", password: "", intent: { op: "allowance", amount: "100000000", recipient: "", chi: 2000 } }))
      .rejects.toThrow(/needs new keys before it can send/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("tells the fee in XIAN, reads the pool allowance and says when the public account is short", async () => {
    const { client, controller, execute, sender } = await setup();
    client.getFeePolicy = vi.fn(async () => sdkPolicy(100n));
    client.getState = vi.fn(async (_contract, variable) => ({ __fixed__: variable === "balances" ? "80" : "1.5" }));
    await expect(controller.privatePayments({ action: "allowance" })).resolves.toEqual({ allowance: "150000000" });
    expect(client.getState).toHaveBeenCalledWith("currency", "approvals", [sender, "con_native_shielded_pool"]);
    const allow = (amount: string) => controller.privatePayments({ action: "prepare", password: "", intent: { op: "allowance", amount, recipient: "", chi: 1000 } });
    await expect(allow("1000000000")).resolves.toMatchObject({ review: { chiRate: "100" } });
    await expect(allow("2000000000")).rejects.toThrow("Your public account has 80 XIAN. You need 20 XIAN, plus up to 66 XIAN for network fees");
    expect(execute).not.toHaveBeenCalled();
  });

  it("turns private XIAN on for the selected node without a profile file", async () => {
    const discover = vi.fn(async () => ({ chain_id: LOCAL_CHAIN, pool_id: "a".repeat(64), first_block_hash: "b".repeat(64) }));
    const store = createStore();
    const checkpoint = vi.fn(async () => "2");
    const history = vi.fn(async () => ({ height: "2", history: { height: 2, block_hash: "c".repeat(64), notes: [], spent: [] } }));
    const controller = new WalletController({
      wallet: { id: "xian-wallet", name: "Xian Wallet", rdns: "org.xian.wallet" }, version: "test", store,
      createClient: () => createClient(), privateEngine: { discover, checkpoint, history, execute: vi.fn(), feeCap: vi.fn() }
    });
    await controller.createOrImportWallet({ password: "secret password", privateKey: PRIVATE_KEY });
    discover.mockRejectedValueOnce(Error("This network has no private XIAN."));
    await expect(controller.privatePayments({ action: "configure" })).rejects.toThrow("This network has no private XIAN.");
    checkpoint.mockRejectedValueOnce(Error("native pool capability or scope mismatch"));
    await expect(controller.privatePayments({ action: "configure" })).rejects.toThrow("profile mismatch");
    checkpoint.mockRejectedValueOnce(Error("native pool capability or scope mismatch: private payload"));
    await expect(controller.privatePayments({ action: "configure" })).rejects.toThrow(/^Could not verify private payment history with the validating node\.$/);
    await expect(controller.privatePayments({ action: "configure" })).resolves.toMatchObject({ configured: true });
    expect(history).not.toHaveBeenCalled();
    expect(discover).toHaveBeenCalledWith(store.current()!.rpcUrl);
    expect(store.current()!.privateProfiles?.[0]?.pin.pool_id).toBe("a".repeat(64));
  });

  it("rejects a manual fee before generating a deposit proof and rechecks an allowance before signing", async () => {
    const { client, controller, execute, feeCap, pin } = await setup();
    await expect(controller.privatePayments({action: "prepare", password: "private-payment",
      intent: {op: "deposit", amount: "1", recipient: "", chi: 2001}
    })).rejects.toThrow(/2000/);
    expect(feeCap).toHaveBeenCalledWith(pin);
    expect(execute).not.toHaveBeenCalled();
    const prepared = await controller.privatePayments({action: "prepare", password: "private-payment",
      intent: {op: "allowance", amount: "1", recipient: "", chi: 2000}
    });
    if (!("review" in prepared) || !prepared.review) throw Error("Missing allowance review");
    feeCap.mockResolvedValue(1999);
    await expect(controller.privatePayments({action: "approve", id: prepared.review.id})).rejects.toThrow(/1999/);
    expect(client.buildTx).not.toHaveBeenCalled();
    expect(client.broadcastTx).not.toHaveBeenCalled();
    expect(client.estimateChi).not.toHaveBeenCalled();
  });

  it.each([
    {contract: "con_native_shielded_pool", function: "pay", kwargs: {record: "local"}},
    {contract: "currency", function: "approve", kwargs: {to: "con_native_shielded_pool", amount: 0}}
  ])("enforces the same policy for a generic $function signed by the wallet", async call => {
    const { client, controller, feeCap, pin, reviewedContext } = await setup();
    await expect(controller.sendDirectTransaction({...call, chi: 2001, reviewedContext})).rejects.toThrow(/2000/);
    expect(feeCap).toHaveBeenCalledWith(pin);
    expect(client.broadcastTx).not.toHaveBeenCalled();
    expect(client.estimateChi).not.toHaveBeenCalled();
  });

  it("requires a fee budget when a dapp prepares a native pool allowance", async () => {
    const { client, controller } = await setup();
    const connect = await controller.startProviderRequest("connect", ORIGIN, {method: "xian_requestAccounts"});
    if (connect.status !== "pending") throw Error("Missing connection review");
    await controller.resolveApproval(connect.approvalId, true);
    const allowance = {contract: "currency", function: "approve", kwargs: {to: "con_native_shielded_pool", amount: 0}};

    await expect(controller.startProviderRequest("missing-budget", ORIGIN, {
      method: "xian_prepareTransaction", params: [{intent: allowance}]
    })).resolves.toMatchObject({status: "rejected", error: {message: expect.stringMatching(/explicit fee budget/)}});
    expect(client.buildTx).not.toHaveBeenCalled();

    await expect(controller.startProviderRequest("with-budget", ORIGIN, {
      method: "xian_prepareTransaction", params: [{intent: {...allowance, chiSupplied: 2000}}]
    })).resolves.toMatchObject({status: "fulfilled", result: {payload: {...allowance, chi_supplied: 2000}}});
  });

  it("checks a dapp's prebuilt transaction and keeps unbudgeted records away from RPC estimates", async () => {
    const { client, controller, sender } = await setup();
    const connect = await controller.startProviderRequest("connect", ORIGIN, {method: "xian_requestAccounts"});
    if (connect.status !== "pending") throw Error("Missing connection review");
    await controller.resolveApproval(connect.approvalId, true);
    const call = {contract: "con_native_shielded_pool", function: "withdraw", kwargs: {record: "local"}};
    await expect(controller.estimateTransactionChi(call)).rejects.toThrow(/private XIAN/);
    const missingBudget = await controller.startProviderRequest("missing", ORIGIN, {
      method: "xian_sendCall", params: [{intent: call}]
    });
    expect(missingBudget).toMatchObject({status: "rejected", error: {message: expect.stringMatching(/explicit fee budget/)}});
    const tx = {payload: {...call, sender, chain_id: LOCAL_CHAIN, nonce: 3, chi_supplied: 2001}};
    const prepared = await controller.startProviderRequest("prebuilt", ORIGIN, {
      method: "xian_signTransaction", params: [{tx}]
    });
    if (prepared.status !== "pending") throw Error("Missing signature review");
    await controller.resolveApproval(prepared.approvalId, true);
    expect(await controller.getProviderRequestStatus("prebuilt")).toMatchObject({
      status: "rejected", error: {message: expect.stringMatching(/2000 chi/)}
    });
    const validTx = { payload: { ...tx.payload, chi_supplied: 2000 } };
    const valid = await controller.startProviderRequest("valid", ORIGIN, {
      method: "xian_signTransaction", params: [{tx: validTx}]
    });
    if (valid.status !== "pending") throw Error("Missing signature review");
    await controller.resolveApproval(valid.approvalId, true);
    expect(await controller.getProviderRequestStatus("valid")).toMatchObject({
      status: "fulfilled", result: {payload: validTx.payload, metadata: {signature: expect.any(String)}}
    });
    expect(client.broadcastTx).not.toHaveBeenCalled();
    expect(client.estimateChi).not.toHaveBeenCalled();
  });
});
