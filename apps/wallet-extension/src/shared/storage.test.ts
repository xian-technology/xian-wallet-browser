import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PENDING_SEND_MS } from "@xian-tech/wallet-core";
import { activityNetworkKey } from "./activity";
import {
  walletStorageConnectionsChanged,
  walletStorageSigningContextChanged,
  AUTO_LOCK_STORAGE_KEY,
  PREFERENCES_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  STORAGE_KEY,
  STORAGE_SCHEMA_VERSION,
  claimApprovalExecution,
  clearWalletState,
  clearUnlockedSession,
  loadAutoLock,
  loadUnlockedSession,
  loadWalletShellMode,
  loadApprovalState,
  listApprovalStates,
  loadContacts,
  updateContacts,
  loadLocalActivityTxs,
  loadRememberedNames,
  rememberName,
  loadRequestState,
  loadWalletState,
  saveWalletState,
  replaceWalletState,
  reserveSendNonce,
  releaseSendNonce,
  saveAutoLock,
  saveUnlockedSession,
  saveWalletShellMode,
  saveApprovalState,
  savePendingApproval,
  upsertLocalActivityTx,
  type StoredLocalActivityTx,
  saveRequestState
} from "./storage";

let storage: Record<string, unknown>;
let sessionStorage: Record<string, unknown>;

function saveLocalActivityTx(networkKey: string, tx: StoredLocalActivityTx): Promise<void> {
  return upsertLocalActivityTx(networkKey, tx.tx_hash, () => tx);
}

function installChromeMock(): void {
  vi.stubGlobal("chrome", {
    runtime: {
      lastError: undefined
    },
    storage: {
      local: {
        get(keys: string[], callback: (result: Record<string, unknown>) => void) {
          const [key] = keys;
          if (!key) {
            callback({});
            return;
          }
          callback({ [key]: storage[key] });
        },
        set(value: Record<string, unknown>, callback: () => void) {
          Object.assign(storage, value);
          callback();
        }
      },
      session: {
        get(keys: string[], callback: (result: Record<string, unknown>) => void) {
          const [key] = keys;
          if (!key) {
            callback({});
            return;
          }
          callback({ [key]: sessionStorage[key] });
        },
        set(value: Record<string, unknown>, callback: () => void) {
          Object.assign(sessionStorage, value);
          callback();
        },
        remove(key: string, callback: () => void) {
          delete sessionStorage[key];
          callback();
        }
      }
    }
  });
}

describe("wallet-extension storage", () => {
  it("reserves each send nonce atomically and prunes it only after chain progress", async () => {
    const key = JSON.stringify(["local", "alice", "7"]);
    const next = JSON.stringify(["local", "alice", "8"]);
    const otherChain = JSON.stringify(["other", "alice", "7"]);
    const [first, second] = await Promise.all([
      reserveSendNonce(key, "FIRST"),
      reserveSendNonce(key, "SECOND"),
    ]);
    expect([first, second]).toEqual([true, false]);
    await releaseSendNonce(key, "SECOND");
    await expect(reserveSendNonce(key, "THIRD")).resolves.toBe(false);
    await expect(reserveSendNonce(otherChain, "OTHER")).resolves.toBe(true);
    await expect(reserveSendNonce(next, "NEXT", 8n)).resolves.toBe(true);
    await expect(reserveSendNonce(key, "THIRD")).resolves.toBe(true);
    await expect(reserveSendNonce(otherChain, "REPLACEMENT")).resolves.toBe(false);
  });

  it("frees the nonce of a refused send at once", async () => {
    const key = JSON.stringify(["local", "alice", "7"]);
    await reserveSendNonce(key, "REFUSED");
    await releaseSendNonce(key, "REFUSED");
    await expect(reserveSendNonce(key, "AGAIN")).resolves.toBe(true);
  });

  it("frees the nonce of a send that no node can still hold", async () => {
    vi.useFakeTimers();
    try {
      const key = JSON.stringify(["local", "alice", "7"]);
      await reserveSendNonce(key, "LOST");
      vi.advanceTimersByTime(PENDING_SEND_MS - 1);
      await expect(reserveSendNonce(key, "SECOND")).resolves.toBe(false);
      vi.advanceTimersByTime(1);
      await expect(reserveSendNonce(key, "SECOND")).resolves.toBe(true);
      await expect(reserveSendNonce(key, "THIRD")).resolves.toBe(false);
      vi.setSystemTime(Date.now() - 24 * 60 * 60_000); // Somebody set the clock back.
      await expect(reserveSendNonce(key, "THIRD")).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("frees a nonce that an earlier version reserved without a time", async () => {
    const key = JSON.stringify(["local", "alice", "7"]);
    storage[STORAGE_KEY] = { version: STORAGE_SCHEMA_VERSION, sendNonces: { [key]: "LOST" } };
    await expect(reserveSendNonce(key, "SECOND")).resolves.toBe(true);
    await expect(reserveSendNonce(key, "THIRD")).resolves.toBe(false);
  });

  beforeEach(() => {
    storage = {};
    sessionStorage = {};
    installChromeMock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("remembers each name once per account and network", async () => {
    await expect(loadRememberedNames("local|alice")).resolves.toEqual([]);
    await rememberName("local|alice", "alice");
    await rememberName("local|alice", "wonder");
    await rememberName("local|alice", "alice");
    await rememberName("local|bob", "bob");
    await expect(loadRememberedNames("local|alice")).resolves.toEqual(["wonder", "alice"]);
    await expect(loadRememberedNames("local|bob")).resolves.toEqual(["bob"]);
  });

  it("starts over when the remembered names are unreadable", async () => {
    storage.xianWalletNames = { "local|alice": ["alice", 7], "local|bob": "bob" };
    await expect(loadRememberedNames("local|alice")).resolves.toEqual(["alice"]);
    await expect(loadRememberedNames("local|bob")).resolves.toEqual([]);
    storage.xianWalletNames = "broken";
    await expect(loadRememberedNames("local|alice")).resolves.toEqual([]);
  });

  function approvalPair() {
    const request = { requestId: "request", origin: "https://dapp.example", request: { method: "xian_requestAccounts" },
      createdAt: 1, updatedAt: 1, status: "pending" as const, approvalId: "approval" };
    const approval = { id: "approval", requestId: "request",
      record: { id: "approval", kind: "connect" as const, origin: request.origin, request: request.request, createdAt: 1 },
      view: { id: "approval", kind: "connect" as const, origin: request.origin, title: "Connect", description: "Connect request", payload: "{}", createdAt: 1 } };
    return { approval, request };
  }

  it("persists a new review and its pending request in one write", async () => {
    const { approval, request } = approvalPair();
    const writes = vi.spyOn(chrome.storage.local, "set");
    await savePendingApproval(approval, request);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await loadRequestState(request.requestId)).toEqual(request);
    expect(await loadApprovalState(approval.id)).toEqual(approval);
  });

  it("only reopens reviews linked to an active request after a restart", async () => {
    const { approval, request } = approvalPair();
    await saveApprovalState(approval);
    expect(await listApprovalStates()).toEqual([]);
    await saveRequestState(request);
    await saveApprovalState(approval);
    expect(await listApprovalStates()).toEqual([approval]);
    await claimApprovalExecution("approval", 2);
    // A window attachment started before the claim and finished afterwards.
    await saveApprovalState({ ...approval, windowId: 42 });
    expect(await listApprovalStates()).toEqual([]);
    expect(await loadApprovalState(approval.id)).toBeNull();
  });

  it.each([{ approvalId: "other" }, { origin: "https://other.example" }])(
    "does not claim a stale review after the request changed to %o", async change => {
      const { approval, request } = approvalPair();
      await saveRequestState({ ...request, ...change });
      await saveApprovalState(approval);
      expect(await claimApprovalExecution("approval", 2)).toBeNull();
      expect((await loadRequestState(request.requestId))?.execution).toBeUndefined();
    }
  );

  it("skips a review whose displayed origin differs from the request", async () => {
    const { approval, request } = approvalPair();
    await savePendingApproval({
      ...approval, view: { ...approval.view, origin: "https://other.example" }
    }, request);
    expect(await listApprovalStates()).toEqual([]);
    expect(await claimApprovalExecution("approval", 2)).toBeNull();
  });

  it("atomically claims an approval once and preserves concurrent request writes", async () => {
    const { approval, request } = approvalPair();
    await Promise.all([saveRequestState(request), saveApprovalState(approval)]);
    const claims = await Promise.all([claimApprovalExecution("approval", 2), claimApprovalExecution("approval", 3)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await loadApprovalState("approval")).toBeNull();
    expect((await loadRequestState("request"))?.execution).toEqual({ startedAt: 2 });
    await Promise.all(Array.from({ length: 8 }, (_, i) => saveRequestState({ ...request, requestId: `other-${i}` })));
    for (let i = 0; i < 8; i++) expect(await loadRequestState(`other-${i}`)).not.toBeNull();
    expect(await claimApprovalExecution("approval", 4)).toBeNull();
  });

  it("keeps what the wallet learned about networks, and states nothing in its place", async () => {
    const wallet = { publicKey: "", encryptedPrivateKey: "", walletEncryptionSalt: "salt", walletEncryptionIterations: 600000, seedSource: "mnemonic", rpcUrl: "http://127.0.0.1:26657", activeNetworkId: "stated", networkPresets: [{ id: "stated", name: "Stated", rpcUrl: "http://127.0.0.1:26657", chainId: "xian-1", strictAccounts: true, dollarToken: "con_usd" }], watchedAssets: [], connectedOrigins: [], createdAt: "now" };
    storage[STORAGE_KEY] = { version: STORAGE_SCHEMA_VERSION, wallet };
    const state = (await loadWalletState())!;
    expect(state).toMatchObject({ publicKey: "", knownChains: {}, lastChains: {}, phraseIsNew: false });
    expect(state.networkPresets[0]).toMatchObject({ strictAccounts: true, dollarToken: "con_usd" });
    const learned = {
      phraseIsNew: true, lastChains: { stated: { rpcUrl: "http://127.0.0.1:26657", chainId: "xian-1" } },
      knownChains: { "xian-1": { strict: true, old: ["a"], shown: { 0: "a" }, searched: true } }
    };
    await saveWalletState({ ...state, ...learned });
    expect(await loadWalletState()).toMatchObject(learned);
  });

  it("preserves newer account keys when a stale settings write finishes later", async () => {
    storage[STORAGE_KEY] = { version: STORAGE_SCHEMA_VERSION, wallet: { publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext", walletEncryptionSalt: "salt", walletEncryptionIterations: 600000, seedSource: "privateKey", rpcUrl: "http://127.0.0.1:26657", activeNetworkId: "xian-local", networkPresets: [], watchedAssets: [], connectedOrigins: [], createdAt: "now" } };
    const stale = (await loadWalletState())!;
    await Promise.all([
      saveWalletState({ ...stale, encryptedAccountVault: "new-encrypted-keys", accountVaultRevision: 1 }),
      saveWalletState(stale)
    ]);
    expect((await loadWalletState())!.encryptedAccountVault).toBe("new-encrypted-keys");
    expect((await loadWalletState())!.accountVaultRevision).toBe(1);
  });

  it.each([STORAGE_SCHEMA_VERSION + 1, "3b"])("neither reads nor replaces data of the unknown format %s", async (version) => {
    const wallet = { publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext", walletEncryptionSalt: "salt", walletEncryptionIterations: 600000, seedSource: "privateKey", rpcUrl: "http://127.0.0.1:26657", activeNetworkId: "local-node", networkPresets: [], watchedAssets: [], connectedOrigins: [], createdAt: "now" } as never;
    await saveWalletState(wallet, { replace: true });
    storage[STORAGE_KEY] = { ...storage[STORAGE_KEY] as object, version, somethingNew: { keep: "me" } };
    const before = JSON.stringify(storage);

    for (const use of [
      loadWalletState,
      () => saveWalletState(wallet, { replace: true }),
      clearWalletState,
      () => saveRequestState({ requestId: "r" } as never),
      () => loadRequestState("r"),
      () => reserveSendNonce('["c","s","0"]', "HASH")
    ]) {
      await expect(use()).rejects.toThrow(/saved by a newer version/);
    }
    expect(JSON.stringify(storage)).toBe(before);
  });

  it("loads versioned wallet state from the storage envelope", async () => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: {
        publicKey: "a".repeat(64),
        encryptedPrivateKey: "ciphertext",
        walletEncryptionSalt: "salt",
        walletEncryptionIterations: 600_000,
        seedSource: "privateKey",
        rpcUrl: "http://custom-rpc",
        dashboardUrl: "http://custom-dashboard",
        activeNetworkId: "custom-network",
        networkPresets: [
          {
            id: "custom-network",
            name: "Custom network",
            rpcUrl: "http://custom-rpc",
            dashboardUrl: "http://custom-dashboard"
          }
        ],
        watchedAssets: [],
        connectedOrigins: ["https://app.example"],
        createdAt: "2026-01-01T00:00:00.000Z"
      },
      providerRequests: {},
      approvals: {}
    };

    const state = await loadWalletState();

    expect(state).toMatchObject({
      publicKey: "a".repeat(64),
      seedSource: "privateKey",
      connectedOrigins: ["https://app.example"],
      activeNetworkId: "custom-network",
      networkPresets: [
        expect.objectContaining({
          id: "custom-network",
          rpcUrl: "http://custom-rpc",
          dashboardUrl: "http://custom-dashboard"
        })
      ]
    });
    expect(storage[STORAGE_KEY]).toMatchObject({
      wallet: expect.objectContaining({
        publicKey: "a".repeat(64),
        walletEncryptionSalt: "salt",
        seedSource: "privateKey",
        activeNetworkId: "custom-network"
      })
    });
  });

  it("advances the private signing context across actor round trips and preserves pending work", async () => {
    storage[STORAGE_KEY] = {version: STORAGE_SCHEMA_VERSION, wallet: {
      publicKey: "a".repeat(64), encryptedPrivateKey: "encrypted", walletEncryptionSalt: "salt", walletEncryptionIterations: 600_000,
    }};
    const initial = (await loadWalletState())!;
    const profile = { version: 1 as const, trust: "validating-node" as const, rpc_url: "http://localhost:26657/",
      chain_id: "fixture", first_block_hash: "a".repeat(64), pool_id: "b".repeat(64) };
    const pending = {hash:"A".repeat(64), wire: "AA=="};
    const configured = { ...initial, privateRevision: 1, privateProfiles: [{network:initial.activeNetworkId, pin:profile, backup:"encrypted", pending}] };
    await replaceWalletState(initial, configured);
    const saved = (await loadWalletState())!;
    expect(saved.privateContextRevision).toBe(0);
    await saveWalletState({...saved,publicKey:"b".repeat(64)});
    await saveWalletState(saved);
    const returned = (await loadWalletState())!;
    expect(returned.privateContextRevision).toBe(2);
    expect(returned.privateProfiles?.[0]?.pending).toEqual(pending);
    await saveWalletState({...returned, privateRevision: 2});
    expect((await loadWalletState())!.privateContextRevision).toBe(2);
  });

  it("replaces only the expected normalized wallet record", async () => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: { publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext", walletEncryptionSalt: "salt", walletEncryptionIterations: 600_000 }
    };
    const original = (await loadWalletState())!;
    const replacement = { ...original, walletEncryptionSalt: "new-salt" };
    expect(await replaceWalletState(original, replacement)).toBe(true);
    await expect(saveWalletState(original)).rejects.toThrow("stale wallet encryption state");
    expect((await loadWalletState())!.walletEncryptionSalt).toBe("new-salt");
    const settings = { ...replacement, createdAt: "new-settings-revision" };
    await saveWalletState(settings);
    expect(await replaceWalletState(replacement, original)).toBe(false);
    expect((await loadWalletState())!.createdAt).toBe(settings.createdAt);
    await clearWalletState();
    expect(await replaceWalletState(settings, replacement)).toBe(false);
    expect(await loadWalletState()).toBeNull();
  });

  it("allows an explicit wallet replacement after a stronger imported work factor", async () => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: { publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext", walletEncryptionSalt: "salt", walletEncryptionIterations: 2_000_000 }
    };
    const current = (await loadWalletState())!;
    const replacement = { ...current, publicKey: "b".repeat(64), walletEncryptionIterations: 600_000 };
    await expect(saveWalletState(replacement)).rejects.toThrow("stale wallet encryption state");
    await saveWalletState(replacement, { replace: true });
    expect((await loadWalletState())!.publicKey).toBe(replacement.publicKey);
    expect((await loadWalletState())!.walletEncryptionIterations).toBe(600_000);
  });

  it("rejects stale saves after removal or same-work-factor replacement", async () => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: { publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext", walletEncryptionSalt: "old-salt", walletEncryptionIterations: 600_000 }
    };
    const stale = (await loadWalletState())!;
    await clearWalletState();
    await expect(saveWalletState(stale)).rejects.toThrow("stale wallet encryption state");
    expect(await loadWalletState()).toBeNull();
    const replacement = { ...stale, walletEncryptionSalt: "new-salt" };
    await saveWalletState(replacement, { replace: true });
    await expect(saveWalletState(stale)).rejects.toThrow("stale wallet encryption state");
    expect((await loadWalletState())!.walletEncryptionSalt).toBe("new-salt");
  });

  it.each([250_000, 600_000, 2_000_000, undefined, 2_000_001, "600000"])("preserves or rejects stored work factor %s", async (iterations) => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: {
        publicKey: "a".repeat(64), encryptedPrivateKey: "ciphertext",
        walletEncryptionSalt: "salt", walletEncryptionIterations: iterations
      }, providerRequests: {}, approvals: {}
    };
    const state = await loadWalletState();
    if (iterations !== 600_000 && iterations !== 2_000_000) {
      expect(state).toBeNull();
    } else {
      expect(state).not.toBeNull();
      expect(state?.walletEncryptionIterations).toBe(iterations);
    }
  });

  it("ignores unversioned wallet state", async () => {
    storage[STORAGE_KEY] = {
      publicKey: "a".repeat(64),
      encryptedPrivateKey: "ciphertext",
      walletEncryptionSalt: "salt",
      seedSource: "privateKey",
      createdAt: "2026-01-01T00:00:00.000Z"
    };

    expect(await loadWalletState()).toBeNull();
  });

  it("round-trips bigint data in persisted requests and approvals", async () => {
    await saveRequestState({
      requestId: "request-1",
      origin: "https://app.example",
      request: {
        method: "xian_sendCall",
        params: [
          {
            intent: {
              contract: "currency",
              function: "transfer",
              kwargs: { amount: 5n },
              chi: 500n
            }
          }
        ]
      },
      createdAt: 1,
      updatedAt: 2,
      status: "fulfilled",
      result: {
        payload: {
          nonce: 7n,
          chi_supplied: 500n
        }
      }
    });

    await saveRequestState({
      requestId: "request-2", approvalId: "approval-1", origin: "https://app.example",
      request: { method: "xian_sendCall" }, createdAt: 3, updatedAt: 3, status: "pending"
    });
    await saveApprovalState({
      id: "approval-1",
      requestId: "request-2",
      record: {
        id: "approval-1",
        origin: "https://app.example",
        kind: "sendCall",
        request: {
          method: "xian_sendCall"
        },
        createdAt: 3
      },
      view: {
        id: "approval-1",
        origin: "https://app.example",
        kind: "sendCall",
        title: "Send contract call",
        description: "desc",
        payload: "{}",
        createdAt: 3
      },
      windowId: 42
    });

    const request = await loadRequestState("request-1");
    const approval = await loadApprovalState("approval-1");

    expect(request?.request.params).toEqual([
      {
        intent: {
          contract: "currency",
          function: "transfer",
          kwargs: { amount: 5n },
          chi: 500n
        }
      }
    ]);
    expect(request?.result).toEqual({
      payload: {
        nonce: 7n,
        chi_supplied: 500n
      }
    });
    expect(approval?.windowId).toBe(42);
  });

  it.each(["http://127.0.0.1:26657", "https://node.example"])("does not add an ID to a wallet predating presets at %s", async rpcUrl => {
    const wallet = { rpcUrl, publicKey: "a".repeat(64), encryptedPrivateKey: "key", walletEncryptionSalt: "salt", walletEncryptionIterations: 600_000 };
    storage[STORAGE_KEY] = { version: STORAGE_SCHEMA_VERSION, wallet };
    const restored = await loadWalletState();
    expect(restored?.rpcUrl).toBe(rpcUrl);
    expect(restored?.networkPresets[0]?.chainId).toBeUndefined();
  });

  it("isolates edits of the same network and keeps older submissions without guessing their chain", async () => {
    const tx = { tx_hash: "old", sender: "alice", contract: "currency", function: "transfer", success: true };
    const key = (configuredChainId: string) => activityNetworkKey({
      activeNetworkId: "local", rpcUrl: "http://node", configuredChainId
    }, "alice");
    expect(await loadLocalActivityTxs(key("a"))).toEqual([]);
    await saveLocalActivityTx("local|http://node|alice", tx);
    for (const chain of ["a", "b"]) {
      await saveLocalActivityTx(key(chain), { ...tx, tx_hash: chain });
      expect(await loadLocalActivityTxs(key(chain))).toEqual([
        expect.objectContaining({ tx_hash: chain }), { ...tx, chainUnknown: true }
      ]);
    }
    expect((await loadLocalActivityTxs(key("a"))).map(row => row.tx_hash)).toEqual(["a", "old"]);
    expect(await loadLocalActivityTxs("local|http://node|alice")).toEqual([tx]);
  });

  it("marks the blank chain bucket unknown before and after the expected ID is set", async () => {
    const tx = { tx_hash: "old", sender: "alice", contract: "currency", function: "transfer", success: true };
    const key = "local|http://node|alice|chain:";
    await saveLocalActivityTx(key, tx);
    for (const chain of ["", "expected", "other"]) {
      expect(await loadLocalActivityTxs(key + chain)).toEqual([{ ...tx, chainUnknown: true }]);
    }
  });

  it("keeps earlier private entries visible but drops their raw details from the next saved journal", async () => {
    const key = "local|http://node|alice";
    const pending = {
      tx_hash: "old", sender: "alice", contract: "con_native_shielded_pool", function: "pay",
      success: false, local: true, local_status: "pending", created_at: "2026-01-03T00:00:00Z"
    } satisfies StoredLocalActivityTx;
    storage.xianWalletLocalActivity = {
      [key]: [{
        ...pending, payload: { kwargs: { record: "sensitive proof" } },
        result: { message: "sensitive message" }, envelope: "sensitive transaction"
      }]
    };
    const visible = await loadLocalActivityTxs(key + "|chain:a");
    expect(visible).toMatchObject([{ ...pending, chainUnknown: true }]);
    expect(JSON.stringify(visible)).not.toContain("sensitive");
    await saveLocalActivityTx(key + "|chain:b", { ...pending, tx_hash: "new", contract: "con_other" });
    expect(JSON.stringify(storage.xianWalletLocalActivity)).not.toContain("sensitive");
    expect(await loadLocalActivityTxs(key)).toMatchObject([pending]);
  });

  it("ignores local activity records without canonical tx_hash", async () => {
    storage.xianWalletLocalActivity = {
      "local|http://127.0.0.1:26657|sender": [
        {
          hash: "legacy-hash",
          sender: "sender",
          contract: "currency",
          function: "transfer",
          success: true,
          local: true
        }
      ]
    };

    await expect(
      loadLocalActivityTxs("local|http://127.0.0.1:26657|sender")
    ).resolves.toEqual([]);
  });

  it("keeps known transaction status when a later duplicate submission is pending", async () => {
    const network = "local|http://127.0.0.1:26657|sender";
    const finalized = {
      tx_hash: "TX-1",
      sender: "sender",
      contract: "currency",
      function: "transfer",
      success: true,
      local: true,
      local_status: "finalized" as const
    };

    await saveLocalActivityTx(network, finalized);
    await saveLocalActivityTx(network, {
      ...finalized, tx_hash: "tx-1", success: false, local_status: "pending"
    });

    await expect(loadLocalActivityTxs(network)).resolves.toEqual([finalized]);
  });

  it("keeps a finalized execution failure when a later duplicate reports admission only", async () => {
    const network = "local|http://127.0.0.1:26657|sender";
    const finalized = {
      tx_hash: "TX-1",
      sender: "sender",
      contract: "currency",
      function: "transfer",
      success: false,
      local_status: "finalized" as const
    };

    await saveLocalActivityTx(network, finalized);
    await saveLocalActivityTx(network, {
      ...finalized, tx_hash: "tx-1", success: true, local_status: "accepted"
    });

    await expect(loadLocalActivityTxs(network)).resolves.toEqual([finalized]);
  });

  it("keeps concurrent journal writes from both networks", async () => {
    const first = {
      tx_hash: "TX-1", sender: "sender", contract: "currency", function: "transfer", success: true
    };
    const second = { ...first, tx_hash: "TX-2" };

    await Promise.all([
      saveLocalActivityTx("first", first),
      saveLocalActivityTx("second", second)
    ]);

    await expect(loadLocalActivityTxs("first")).resolves.toEqual([first]);
    await expect(loadLocalActivityTxs("second")).resolves.toEqual([second]);
  });

  it("can save activity again after the device rejects a write", async () => {
    const tx = {
      tx_hash: "TX-1", sender: "sender", contract: "currency", function: "transfer", success: true
    };
    vi.spyOn(chrome.storage.local, "set").mockImplementationOnce((_value, callback) => {
      if (typeof callback !== "function") throw new Error("Missing storage callback");
      chrome.runtime.lastError = { message: "device is full" };
      callback();
      chrome.runtime.lastError = undefined;
    });

    await expect(saveLocalActivityTx("network", tx)).rejects.toThrow("device is full");
    await saveLocalActivityTx("network", tx);

    await expect(loadLocalActivityTxs("network")).resolves.toEqual([tx]);
  });

  it("round-trips unlocked session state through chrome.storage.session", async () => {
    await saveUnlockedSession({
      publicKey: "22".repeat(32),
      expiresAt: 12345,
      sessionKey: "session-key"
    });

    expect(sessionStorage[SESSION_STORAGE_KEY]).toEqual({
      publicKey: "22".repeat(32),
      expiresAt: 12345,
      sessionKey: "session-key"
    });
    expect(await loadUnlockedSession()).toEqual({
      publicKey: "22".repeat(32),
      expiresAt: 12345,
      sessionKey: "session-key"
    });

    await clearUnlockedSession();
    expect(await loadUnlockedSession()).toBeNull();
  });

  it("clears legacy unlocked sessions that contain raw secrets", async () => {
    sessionStorage[SESSION_STORAGE_KEY] = {
      privateKey: "11".repeat(32),
      mnemonic: "test test test",
      sessionKey: "session-key",
      expiresAt: 12345
    };

    expect(await loadUnlockedSession()).toBeNull();
    expect(sessionStorage[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  it("persists the preferred wallet shell mode", async () => {
    expect(await loadWalletShellMode()).toBe("popup");

    await saveWalletShellMode("sidePanel");

    expect(storage[PREFERENCES_STORAGE_KEY]).toBe("sidePanel");
    expect(await loadWalletShellMode()).toBe("sidePanel");
  });

  it("defaults auto-lock to enabled and persists explicit overrides", async () => {
    expect(await loadAutoLock()).toBe(true);

    await saveAutoLock(false);

    expect(storage[AUTO_LOCK_STORAGE_KEY]).toBe(false);
    expect(await loadAutoLock()).toBe(false);

    await saveAutoLock(true);

    expect(storage[AUTO_LOCK_STORAGE_KEY]).toBe(true);
    expect(await loadAutoLock()).toBe(true);
  });

  it("keeps the contacts and names two windows save at the same time", async () => {
    const contact = (id: string) => ({ id, name: id, address: id.repeat(64) });
    await updateContacts(() => [contact("a")]);
    await Promise.all([
      updateContacts((contacts) => [...contacts, contact("b")]),
      updateContacts((contacts) => contacts.filter(({ id }) => id !== "a")),
      updateContacts((contacts) => [...contacts, contact("c")]),
      rememberName("network", "alice"),
      rememberName("network", "bob")
    ]);
    expect(await loadContacts()).toEqual([contact("b"), contact("c")]);
    expect(await loadRememberedNames("network")).toEqual(["alice", "bob"]);
  });

  it("clears only the wallet state while preserving request history", async () => {
    storage[STORAGE_KEY] = {
      version: STORAGE_SCHEMA_VERSION,
      wallet: {
        publicKey: "a".repeat(64),
        encryptedPrivateKey: "ciphertext",
        walletEncryptionSalt: "salt",
        seedSource: "privateKey",
        rpcUrl: "http://custom-rpc",
        dashboardUrl: "http://custom-dashboard",
        activeNetworkId: "custom-network",
        networkPresets: [
          {
            id: "custom-network",
            name: "Custom network",
            rpcUrl: "http://custom-rpc",
            dashboardUrl: "http://custom-dashboard"
          }
        ],
        watchedAssets: [],
        connectedOrigins: [],
        createdAt: "2026-01-01T00:00:00.000Z"
      },
      providerRequests: {
        "request-1": {
          requestId: "request-1",
          origin: "https://app.example",
          request: { method: "xian_signMessage", params: [{ message: "hi" }] },
          createdAt: 1,
          updatedAt: 2,
          status: "rejected",
          error: {
            name: "ProviderUnauthorizedError",
            message: "wallet was removed",
            code: 4100
          }
        }
      },
      approvals: {}
    };

    await clearWalletState();

    expect(await loadWalletState()).toBeNull();
    expect(await loadRequestState("request-1")).toEqual(
      expect.objectContaining({
        status: "rejected"
      })
    );
  });
});


describe("wallet page signing-context changes", () => {
  const wallet = {
    publicKey: "a".repeat(64), rpcUrl: "http://localhost:26657", activeNetworkId: "local",
    networkPresets: [{ id: "local", chainId: "xian-local", allowInsecureHttp: true }]
  };
  const changed = (next: object | null) => walletStorageSigningContextChanged({
    oldValue: { wallet }, newValue: { wallet: next }
  });

  it("refreshes for another page's account, RPC, selected network, chain or transport change", () => {
    expect(changed({ ...wallet, publicKey: "b".repeat(64) })).toBe(true);
    expect(changed({ ...wallet, rpcUrl: "http://localhost:36657" })).toBe(true);
    expect(changed({ ...wallet, activeNetworkId: "second" })).toBe(true);
    expect(changed({ ...wallet, networkPresets: [{ id: "local", chainId: "other" }] })).toBe(true);
    expect(changed({ ...wallet, networkPresets: [{ ...wallet.networkPresets[0], allowInsecureHttp: false }] })).toBe(true);
    expect(changed(null)).toBe(true);
  });

  it("preserves an active form when unrelated wallet storage changes", () => {
    expect(changed({ ...wallet, watchedAssets: [] })).toBe(false);
    expect(changed({ ...wallet, networkPresets: [{ id: "other", chainId: "other-chain" }, ...wallet.networkPresets] })).toBe(false);
    expect(walletStorageSigningContextChanged({ oldValue: { wallet }, newValue: { wallet, approvals: {} } })).toBe(false);
    expect(walletStorageSigningContextChanged({ newValue: { wallet } })).toBe(false);
    expect(walletStorageSigningContextChanged(null)).toBe(false);
  });

  it("tells when a site was connected, disconnected, or got or lost a rule", () => {
    const site = "https://app.example", rule = { id: "p1", origin: site };
    const connected = { ...wallet, connectedOrigins: [site], connectedDappMetadata: { [site]: { name: "App" } }, trustedDappPolicies: [rule] };
    const changes = (next: object | null) => walletStorageConnectionsChanged({ oldValue: { wallet: connected }, newValue: { wallet: next } });
    expect(changes({ ...connected, connectedOrigins: [] })).toBe(true);
    expect(changes({ ...connected, connectedDappMetadata: { [site]: { name: "New name" } } })).toBe(true);
    expect(changes({ ...connected, trustedDappPolicies: [] })).toBe(true);
    // Counting the use of a rule happens with every call a site makes by itself.
    expect(changes({ ...connected, trustedDappPolicies: [{ ...rule, lastUsedAt: 5 }], watchedAssets: [] })).toBe(false);
    expect(changes(null)).toBe(true);
    expect(walletStorageConnectionsChanged({ newValue: { wallet: connected } })).toBe(false);
    expect(walletStorageConnectionsChanged(null)).toBe(false);
  });
});
