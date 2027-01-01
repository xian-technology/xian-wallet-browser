import { UNLOCKED_SESSION_TIMEOUT_MS, WalletController, type ApprovalView, type WalletTransactionActivity } from "@xian-tech/wallet-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { RuntimeMessage } from "../shared/messages";
import type { MessageSender } from "./message-sender";

// Pins the background runtime-message contract the way Chrome drives it: a
// message reaches the registered onMessage listener, the listener answers
// through sendResponse. Wallet-core and extension storage are replaced by
// recording fakes so every message type can be checked for the exact wallet
// call it makes and the exact response it sends.

const CONTROLLER_METHODS = [
  "privatePayments",
  "receiveAddress",
  "openAccountFile",
  "addAccount",
  "attachApprovalWindow",
  "createOrImportWallet",
  "disconnectAllOrigins",
  "disconnectOrigin",
  "dismissApproval",
  "estimateTransactionChi",
  "exportWallet",
  "getApprovalView",
  "getAssetBalanceSnapshot",
  "getFeePolicy",
  "lookupAccount",
  "getNameOffer",
  "getNames",
  "getNameStanding",
  "getNamePictures",
  "getNamePicture",
  "getStaking",
  "getStakingRewards",
  "getStakeToFetch",
  "getXianPrice",
  "getUpgrade",
  "getKeyChange",
  "saveKeyChangeBackup",
  "confirmKeyChange",
  "sendKeyChange",
  "openChangedKeys",
  "saveUpgradeBackup",
  "confirmUpgradeBackup",
  "sendUpgrade",
  "getContractMethods",
  "getDetectedAssets",
  "getDexSnapshot",
  "getPopupState",
  "getProviderRequestStatus",
  "getTokenMetadata",
  "importWalletBackup",
  "listApprovalStates",
  "lockWallet",
  "removeAccount",
  "removeNetworkPreset",
  "removeTrustedDappPolicy",
  "removeWallet",
  "removeWatchedAsset",
  "renameAccount",
  "resolveApproval",
  "revealMnemonic",
  "revealPrivateKey",
  "saveNetworkPreset",
  "sendDirectTransaction",
  "startProviderRequest",
  "switchAccount",
  "switchNetwork",
  "touchUnlockedSession",
  "trackAsset",
  "unlockWallet",
  "updateAssetSettings",
  "updateSettings",
  "updateWatchedAssetDecimals"
] as const;

type ControllerMethod = (typeof CONTROLLER_METHODS)[number];

const fakes = vi.hoisted(() => {
  const storageNames = [
    "claimApprovalExecution",
    "clearUnlockedSession",
    "clearWalletState",
    "deleteApprovalState",
    "deleteRequestState",
    "listApprovalStates",
    "listRequestStates",
    "loadApprovalState",
    "loadAutoLock",
    "loadContacts",
    "loadRequestState",
    "loadUnlockedSession",
    "loadWalletShellMode",
    "loadWalletState",
    "reserveSendNonce",
    "releaseSendNonce",
    "replaceWalletState",
    "saveApprovalState",
    "savePendingApproval",
    "saveAutoLock",
    "updateContacts",
    "upsertLocalActivityTx",
    "saveRequestState",
    "saveUnlockedSession",
    "saveWalletShellMode",
    "saveWalletState"
  ];
  return {
    controller: {} as Record<string, Mock>,
    storage: Object.fromEntries(storageNames.map((name) => [name, vi.fn()])) as Record<string, Mock>
  };
});

vi.mock("@xian-tech/wallet-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xian-tech/wallet-core")>();
  return {
    ...actual,
    WalletController: vi.fn(function () {
      return fakes.controller;
    })
  };
});

vi.mock("../shared/storage", () => ({ ...fakes.storage }));

const EXTENSION_ID = "wallet-extension-id";
const POPUP: MessageSender = {
  id: EXTENSION_ID,
  url: `chrome-extension://${EXTENSION_ID}/popup.html`
};
const DAPP: MessageSender = {
  id: EXTENSION_ID,
  url: "https://dapp.example/page",
  origin: "https://dapp.example",
  tab: { id: 7 }
};
const POPUP_STATE = {
  hasWallet: true,
  unlocked: true,
  publicKey: "pk_owner",
  activeNetworkId: "local",
  rpcUrl: "http://127.0.0.1:26657"
};

type Listener = (
  message: unknown,
  sender: MessageSender,
  sendResponse: (response: unknown) => void
) => unknown;

let listener: Listener;
const chromeFake = {
  runtime: {
    id: EXTENSION_ID,
    getURL: vi.fn((path: string) => `chrome-extension://${EXTENSION_ID}/${path}`),
    sendMessage: vi.fn(),
    onMessage: { addListener: vi.fn((registered: Listener) => (listener = registered)) },
    onInstalled: { addListener: vi.fn() },
    onStartup: { addListener: vi.fn() }
  },
  action: {
    setBadgeText: vi.fn(),
    setBadgeBackgroundColor: vi.fn(),
    setPopup: vi.fn()
  },
  windows: {
    create: vi.fn(),
    get: vi.fn(),
    getAll: vi.fn(),
    onRemoved: { addListener: vi.fn() }
  },
  tabs: { query: vi.fn(), sendMessage: vi.fn() }
};

function controller(method: ControllerMethod): Mock {
  return fakes.controller[method]!;
}

function storage(name: string): Mock {
  return fakes.storage[name]!;
}

function resetFakes(): void {
  for (const method of CONTROLLER_METHODS) {
    fakes.controller[method] = vi.fn().mockResolvedValue({ from: method });
  }
  controller("getPopupState").mockResolvedValue(POPUP_STATE);
  controller("listApprovalStates").mockResolvedValue([]);
  controller("touchUnlockedSession").mockResolvedValue(undefined);
  for (const fake of Object.values(fakes.storage)) {
    fake.mockReset().mockResolvedValue(undefined);
  }
  storage("listApprovalStates").mockResolvedValue([]);
  storage("loadWalletShellMode").mockResolvedValue("popup");
  storage("loadUnlockedSession").mockResolvedValue(null);
  for (const group of [chromeFake.action, chromeFake.windows, chromeFake.tabs]) {
    for (const fake of Object.values(group)) {
      if (typeof fake === "function") {
        (fake as Mock).mockReset().mockResolvedValue(undefined);
      }
    }
  }
  chromeFake.windows.getAll.mockResolvedValue([]);
  chromeFake.runtime.sendMessage.mockReset().mockResolvedValue(undefined);
}

interface Dispatched {
  returned: unknown;
  response: unknown;
}

function dispatch(message: unknown, sender: MessageSender = POPUP): Promise<Dispatched> {
  return new Promise((resolve) => {
    const box: { returned?: unknown } = {};
    box.returned = listener(message, sender, (response) =>
      resolve({ returned: box.returned, response })
    );
  });
}

function unsupported() {
  return {
    ok: false,
    error: { name: "Error", message: "unsupported runtime message", code: undefined, data: undefined }
  };
}

beforeAll(async () => {
  vi.stubGlobal("chrome", chromeFake);
  resetFakes();
  await import("./index");
});

beforeEach(() => {
  resetFakes();
});

afterEach(() => {
  vi.useRealTimers();
});

// Every message type that is answered by forwarding message fields to one
// wallet controller method and returning its result unchanged.
const CONTROLLER_PASSTHROUGH = {
  wallet_get_asset_balances: [{ type: "wallet_get_asset_balances" }, "getAssetBalanceSnapshot", []],
  wallet_get_detected_assets: [{ type: "wallet_get_detected_assets" }, "getDetectedAssets", []],
  wallet_get_token_metadata: [
    { type: "wallet_get_token_metadata", contract: "con_token" },
    "getTokenMetadata",
    ["con_token"]
  ],
  wallet_track_asset: [
    { type: "wallet_track_asset", asset: { contract: "con_token", symbol: "TOK", decimals: 4 } },
    "trackAsset",
    [{ contract: "con_token", symbol: "TOK", decimals: 4 }]
  ],
  wallet_update_assets: [
    { type: "wallet_update_assets", assets: [{ contract: "currency", hidden: true, order: 2 }] },
    "updateAssetSettings",
    [[{ contract: "currency", hidden: true, order: 2 }]]
  ],
  wallet_update_asset_decimals: [
    { type: "wallet_update_asset_decimals", contract: "con_token", decimals: 6 },
    "updateWatchedAssetDecimals",
    ["con_token", 6]
  ],
  wallet_estimate_transaction: [
    { type: "wallet_estimate_transaction", contract: "currency", function: "transfer", kwargs: { amount: 1 } },
    "estimateTransactionChi",
    [{ contract: "currency", function: "transfer", kwargs: { amount: 1 } }]
  ],
  wallet_get_fee_policy: [{ type: "wallet_get_fee_policy" }, "getFeePolicy", []],
  wallet_lookup_account: [{ type: "wallet_lookup_account", text: "alice" }, "lookupAccount", ["alice"]],
  wallet_get_name_offer: [{ type: "wallet_get_name_offer" }, "getNameOffer", []],
  wallet_get_names: [{ type: "wallet_get_names", remembered: ["alice"] }, "getNames", [["alice"]]],
  wallet_get_name_standing: [{ type: "wallet_get_name_standing", name: "alice" }, "getNameStanding", ["alice"]],
  wallet_get_name_pictures: [{ type: "wallet_get_name_pictures" }, "getNamePictures", []],
  wallet_get_name_picture: [{ type: "wallet_get_name_picture", text: "con_nft/1" }, "getNamePicture", ["con_nft/1"]],
  wallet_get_staking: [{ type: "wallet_get_staking" }, "getStaking", []],
  wallet_get_staking_rewards: [{ type: "wallet_get_staking_rewards" }, "getStakingRewards", []],
  wallet_get_stake_to_fetch: [{ type: "wallet_get_stake_to_fetch" }, "getStakeToFetch", []],
  wallet_get_xian_price: [{ type: "wallet_get_xian_price", currency: "EUR" }, "getXianPrice", ["EUR"]],
  wallet_send_direct_transaction: [
    {
      type: "wallet_send_direct_transaction",
      contract: "currency",
      function: "transfer",
      kwargs: { amount: 2 },
      chi: 900,
      reviewedContext: { account: "sender", network: { presetId: "local", rpcUrl: "http://127.0.0.1:26657" } }
    },
    "sendDirectTransaction",
    [{
      contract: "currency", function: "transfer", kwargs: { amount: 2 }, chi: 900,
      reviewedContext: { account: "sender", network: { presetId: "local", rpcUrl: "http://127.0.0.1:26657" } }
    }]
  ],
  wallet_get_contract_methods: [
    { type: "wallet_get_contract_methods", contract: "con_dex" },
    "getContractMethods",
    ["con_dex"]
  ],
  wallet_get_dex_snapshot: [{ type: "wallet_get_dex_snapshot" }, "getDexSnapshot", []],
  wallet_unlock: [{ type: "wallet_unlock", password: "pw" }, "unlockWallet", ["pw"]],
  wallet_lock: [{ type: "wallet_lock" }, "lockWallet", []],
  wallet_remove: [{ type: "wallet_remove" }, "removeWallet", []],
  wallet_update_settings: [
    { type: "wallet_update_settings", rpcUrl: "http://127.0.0.1:26657", networkName: "Local" },
    "updateSettings",
    [{ type: "wallet_update_settings", rpcUrl: "http://127.0.0.1:26657", networkName: "Local" }]
  ],
  wallet_save_network_preset: [
    { type: "wallet_save_network_preset", name: "Local", rpcUrl: "http://127.0.0.1:26657", makeActive: true },
    "saveNetworkPreset",
    [{ type: "wallet_save_network_preset", name: "Local", rpcUrl: "http://127.0.0.1:26657", makeActive: true }]
  ],
  wallet_switch_network: [{ type: "wallet_switch_network", presetId: "local" }, "switchNetwork", ["local"]],
  wallet_remove_network_preset: [
    { type: "wallet_remove_network_preset", presetId: "old" },
    "removeNetworkPreset",
    ["old"]
  ],
  wallet_disconnect_origin: [
    { type: "wallet_disconnect_origin", origin: "https://dapp.example" },
    "disconnectOrigin",
    ["https://dapp.example"]
  ],
  wallet_disconnect_all_origins: [{ type: "wallet_disconnect_all_origins" }, "disconnectAllOrigins", []],
  wallet_remove_trusted_dapp_policy: [
    { type: "wallet_remove_trusted_dapp_policy", policyId: "policy-1" },
    "removeTrustedDappPolicy",
    ["policy-1"]
  ],
  wallet_remove_asset: [{ type: "wallet_remove_asset", contract: "con_token" }, "removeWatchedAsset", ["con_token"]],
  wallet_private_payments: [{type:"wallet_private_payments",input:{action:"status"}},"privatePayments",[{action:"status"}]],
  wallet_receive_address: [{ type: "wallet_receive_address" }, "receiveAddress", []],
  wallet_open_account_file: [{ type: "wallet_open_account_file", file: "{}", password: "pw", address: "ab" }, "openAccountFile", ["{}", "pw", "ab"]],
  wallet_get_upgrade: [{ type: "wallet_get_upgrade" }, "getUpgrade", []],
  wallet_save_upgrade_backup: [{ type: "wallet_save_upgrade_backup", password: "pw" }, "saveUpgradeBackup", ["pw"]],
  wallet_confirm_upgrade_backup: [
    { type: "wallet_confirm_upgrade_backup", backup: { version: 3 } as never, password: "pw" },
    "confirmUpgradeBackup",
    [{ version: 3 }, "pw"]
  ],
  wallet_send_upgrade: [{ type: "wallet_send_upgrade", cost: "8.192" }, "sendUpgrade", ["8.192"]],
  wallet_get_key_change: [{ type: "wallet_get_key_change" }, "getKeyChange", []],
  wallet_save_key_change_backup: [{ type: "wallet_save_key_change_backup", password: "pw" }, "saveKeyChangeBackup", ["pw"]],
  wallet_confirm_key_change: [{ type: "wallet_confirm_key_change", file: "{}", password: "pw" }, "confirmKeyChange", ["{}", "pw"]],
  wallet_send_key_change: [
    { type: "wallet_send_key_change", cost: "8.192", old: { file: "{}", password: "pw" } },
    "sendKeyChange",
    ["8.192", { file: "{}", password: "pw" }]
  ],
  wallet_open_changed_keys: [{ type: "wallet_open_changed_keys", file: "{}", password: "pw" }, "openChangedKeys", ["{}", "pw"]],
  wallet_add_account: [{ type: "wallet_add_account" }, "addAccount", []],
  wallet_switch_account: [{ type: "wallet_switch_account", index: 2, address: "a" }, "switchAccount", [2, "a"]],
  wallet_rename_account: [
    { type: "wallet_rename_account", index: 1, name: "Savings" },
    "renameAccount",
    [1, "Savings"]
  ],
  wallet_remove_account: [{ type: "wallet_remove_account", index: 3 }, "removeAccount", [3]],
  wallet_export: [{ type: "wallet_export", password: "pw" }, "exportWallet", ["pw"]],
  wallet_import_backup: [
    { type: "wallet_import_backup", backup: { version: 1 } as never, password: "pw" },
    "importWalletBackup",
    [{ version: 1 }, "pw"]
  ],
  wallet_reveal_mnemonic: [{ type: "wallet_reveal_mnemonic", password: "pw" }, "revealMnemonic", ["pw"]],
  wallet_reveal_private_key: [{ type: "wallet_reveal_private_key", password: "pw" }, "revealPrivateKey", ["pw"]],
  approval_get: [{ type: "approval_get", approvalId: "approval-1" }, "getApprovalView", ["approval-1"]]
} satisfies Partial<Record<RuntimeMessage["type"], [RuntimeMessage, ControllerMethod, unknown[]]>>;

// Message types whose behaviour is more than a controller passthrough; each
// has its own test below.
const DEDICATED = [
  "wallet_get_popup_state",
  "wallet_create",
  "wallet_set_shell_mode",
  "wallet_get_auto_lock",
  "wallet_set_auto_lock",
  "contacts_get",
  "contacts_add",
  "contacts_remove",
  "approval_resolve",
  "provider_request",
  "provider_request_status",
  "provider_event"
] as const;

// Compile-time guard: adding a RuntimeMessage type without pinning it here
// fails the typecheck.
type PinnedType = keyof typeof CONTROLLER_PASSTHROUGH | (typeof DEDICATED)[number];
const everyTypePinned: [Exclude<RuntimeMessage["type"], PinnedType>] extends [never] ? true : never = true;

describe("background runtime message listener", () => {
  it("pins every runtime message type exactly once", () => {
    expect(everyTypePinned).toBe(true);
    const passthrough = Object.keys(CONTROLLER_PASSTHROUGH);
    expect(passthrough.filter((type) => (DEDICATED as readonly string[]).includes(type))).toEqual([]);
    expect(passthrough.length + DEDICATED.length).toBe(65);
  });

  it.each(Object.entries(CONTROLLER_PASSTHROUGH))(
    "%s forwards to the wallet controller and answers with its result",
    async (_type, [message, method, args]) => {
      const { returned, response } = await dispatch(message);

      expect(returned).toBe(true);
      expect(controller(method)).toHaveBeenCalledTimes(1);
      expect(controller(method).mock.calls[0]).toEqual(args);
      expect(response).toEqual({ ok: true, result: { from: method } });
    }
  );

  it("wallet_get_popup_state answers popup state with the shell mode", async () => {
    storage("loadWalletShellMode").mockResolvedValue("sidePanel");

    const { response } = await dispatch({ type: "wallet_get_popup_state" });

    expect(response).toEqual({ ok: true, result: { ...POPUP_STATE, shellMode: "sidePanel" } });
  });

  it("wallet_create passes the whole message and attaches the runtime popup state", async () => {
    const message = { type: "wallet_create", password: "pw", createWithMnemonic: true };
    controller("createOrImportWallet").mockResolvedValue({ mnemonic: "words", popupState: { stale: true } });

    const { response } = await dispatch(message);

    expect(controller("createOrImportWallet").mock.calls).toEqual([[message]]);
    expect(response).toEqual({
      ok: true,
      result: { mnemonic: "words", popupState: { ...POPUP_STATE, shellMode: "popup" } }
    });
  });

  it.each([
    ["sidePanel", "sidePanel", ""],
    ["popup", "popup", "popup.html"],
    ["bogus", "popup", "popup.html"]
  ])("wallet_set_shell_mode %s stores %s and answers the popup state", async (requested, stored, popup) => {
    storage("loadWalletShellMode").mockResolvedValue(stored);

    const { response } = await dispatch({ type: "wallet_set_shell_mode", shellMode: requested });

    expect(storage("saveWalletShellMode").mock.calls).toEqual([[stored]]);
    expect(chromeFake.action.setPopup).toHaveBeenLastCalledWith({ popup });
    expect(response).toEqual({ ok: true, result: { ...POPUP_STATE, shellMode: stored } });
  });

  it("wallet_get_auto_lock answers the stored preference", async () => {
    storage("loadAutoLock").mockResolvedValue(false);

    const { response } = await dispatch({ type: "wallet_get_auto_lock" });

    expect(response).toEqual({ ok: true, result: false });
  });

  it.each([
    [true, 1_000 + UNLOCKED_SESSION_TIMEOUT_MS],
    [false, Number.MAX_SAFE_INTEGER]
  ])("wallet_set_auto_lock %s saves the preference and moves the session expiry", async (enabled, expiresAt) => {
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    storage("loadUnlockedSession").mockResolvedValue({ expiresAt: 5, secret: "kept" });

    const { response } = await dispatch({ type: "wallet_set_auto_lock", enabled });

    expect(storage("saveAutoLock").mock.calls).toEqual([[enabled]]);
    expect(storage("saveUnlockedSession").mock.calls).toEqual([[{ expiresAt, secret: "kept" }]]);
    expect(response).toEqual({ ok: true, result: { ...POPUP_STATE, shellMode: "popup" } });
  });

  it("wallet_set_auto_lock without an unlocked session only saves the preference", async () => {
    const { response } = await dispatch({ type: "wallet_set_auto_lock", enabled: true });

    expect(storage("saveAutoLock").mock.calls).toEqual([[true]]);
    expect(storage("saveUnlockedSession")).not.toHaveBeenCalled();
    expect(response).toEqual({ ok: true, result: { ...POPUP_STATE, shellMode: "popup" } });
  });

  it("contacts_get answers the stored contacts", async () => {
    const contacts = [{ id: "1", name: "Ann", address: "pk_ann" }];
    storage("loadContacts").mockResolvedValue(contacts);

    const { response } = await dispatch({ type: "contacts_get" });

    expect(response).toEqual({ ok: true, result: contacts });
  });

  it("contacts_add and contacts_remove change the stored contacts, not a window's copy", async () => {
    const ann = { id: "1", name: "Ann", address: "pk_ann" };
    const bob = { id: "2", name: "Bob", address: "pk_bob" };
    storage("updateContacts").mockImplementation(async (update) => update([ann]));

    expect((await dispatch({ type: "contacts_add", contact: bob })).response).toEqual({ ok: true, result: [ann, bob] });
    expect((await dispatch({ type: "contacts_remove", id: "1" })).response).toEqual({ ok: true, result: [] });
  });

  it("approval_resolve resolves with the trust scope and refreshes the badge", async () => {
    storage("listApprovalStates").mockResolvedValue([{ id: "a" }, { id: "b" }]);

    const { response } = await dispatch({
      type: "approval_resolve",
      approvalId: "approval-1",
      approved: true,
      trust: { kind: "exact" }
    });
    await vi.waitFor(() => expect(chromeFake.action.setBadgeText).toHaveBeenCalledWith({ text: "2" }));

    expect(controller("resolveApproval").mock.calls).toEqual([["approval-1", true, { trust: { kind: "exact" } }]]);
    expect(response).toEqual({ ok: true, result: { from: "resolveApproval" } });
  });

  it.each(["approval_get", "approval_resolve"])("%s skips approval-window synchronization", async (type) => {
    await dispatch({ type, approvalId: "approval-1", approved: false });

    expect(controller("listApprovalStates")).not.toHaveBeenCalled();
  });

  it("other messages synchronize approval windows before the handler runs", async () => {
    await dispatch({ type: "wallet_lock" });

    const sync = controller("listApprovalStates").mock.invocationCallOrder[0]!;
    expect(sync).toBeLessThan(controller("lockWallet").mock.invocationCallOrder[0]!);
  });

  it("user commands extend the unlocked session before anything else", async () => {
    await dispatch({ type: "wallet_lock" });

    const touched = controller("touchUnlockedSession").mock.invocationCallOrder[0]!;
    expect(touched).toBeLessThan(controller("listApprovalStates").mock.invocationCallOrder[0]!);
  });

  it("passive reads do not extend the unlocked session", async () => {
    await dispatch({ type: "wallet_get_popup_state" });

    expect(controller("touchUnlockedSession")).not.toHaveBeenCalled();
  });

  it("provider_request binds the sender origin and answers a pending result without publishing", async () => {
    controller("startProviderRequest").mockResolvedValue({ status: "pending", approvalId: "a" });
    const request = { method: "xian_sendTransaction", params: [] };

    const { response } = await dispatch(
      {
        type: "provider_request",
        requestId: "r1",
        origin: "https://forged.example",
        request,
        dappMetadata: { name: "Dapp" }
      },
      DAPP
    );

    expect(controller("startProviderRequest").mock.calls).toEqual([
      ["r1", "https://dapp.example", request, { dappMetadata: { name: "Dapp" } }]
    ]);
    expect(controller("touchUnlockedSession")).not.toHaveBeenCalled();
    expect(chromeFake.runtime.sendMessage).not.toHaveBeenCalled();
    expect(response).toEqual({ ok: true, result: { status: "pending", approvalId: "a" } });
  });

  it("provider_request_status returns the durable result without journaling it again", async () => {
    const result = { status: "fulfilled", result: { submitted: true, txHash: "H3" } };
    controller("getProviderRequestStatus").mockResolvedValue(result);

    const { response } = await dispatch(
      { type: "provider_request_status", requestId: "r3", origin: "https://forged.example", consume: true },
      DAPP
    );

    expect(controller("getProviderRequestStatus").mock.calls).toEqual([
      ["r3", { origin: "https://dapp.example", consume: true }]
    ]);
    expect(storage("upsertLocalActivityTx")).not.toHaveBeenCalled();
    expect(chromeFake.runtime.sendMessage).not.toHaveBeenCalled();
    expect(response).toEqual({ ok: true, result });
  });

  it("provider_event is not handled by the background and is rejected after the shared steps", async () => {
    const { returned, response } = await dispatch({ type: "provider_event", event: "x", args: [] });

    expect(returned).toBe(true);
    expect(controller("touchUnlockedSession")).toHaveBeenCalledTimes(1);
    expect(controller("listApprovalStates")).toHaveBeenCalledTimes(1);
    expect(response).toEqual(unsupported());
  });

  it.each(["wallet_unknown", "constructor", "toString", "__proto__", "hasOwnProperty"])(
    "unknown type %s is rejected as unsupported",
    async (type) => {
      const { response } = await dispatch({ type });

      expect(response).toEqual(unsupported());
    }
  );

  it("ignores its own wallet_activity_changed broadcast synchronously", () => {
    const sendResponse = vi.fn();

    const returned = listener({ type: "wallet_activity_changed" }, POPUP, sendResponse);

    expect(returned).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
    expect(controller("touchUnlockedSession")).not.toHaveBeenCalled();
  });

  it("rejects an untrusted sender before touching the wallet", async () => {
    const { response } = await dispatch({ type: "wallet_lock" }, { ...POPUP, id: "other-extension" });

    expect(response).toEqual({
      ok: false,
      error: { name: "Error", message: "untrusted runtime sender", code: undefined, data: undefined }
    });
    expect(controller("touchUnlockedSession")).not.toHaveBeenCalled();
    expect(controller("lockWallet")).not.toHaveBeenCalled();
  });

  it("rejects wallet commands from web pages", async () => {
    const { response } = await dispatch({ type: "wallet_export", password: "pw" }, DAPP);

    expect(response).toMatchObject({
      ok: false,
      error: { message: "wallet commands require a packaged wallet page" }
    });
    expect(controller("exportWallet")).not.toHaveBeenCalled();
  });

  it("answers a handler failure with the serialized error", async () => {
    controller("unlockWallet").mockRejectedValue(
      Object.assign(new TypeError("wrong password"), { code: 4100, data: { attempts: 1 } })
    );

    const { response } = await dispatch({ type: "wallet_unlock", password: "bad" });

    expect(response).toEqual({
      ok: false,
      error: { name: "TypeError", message: "wrong password", code: 4100, data: { attempts: 1 } }
    });
  });
});

describe("worker activity journal", () => {
  const scope = { publicKey: "old-account", activeNetworkId: "old-network", rpcUrl: "http://127.0.0.1:26659" };
  const networkKey = "old-network|http://127.0.0.1:26659|old-account|chain:";
  const activity: WalletTransactionActivity = {
    scope, txHash: "HASH", status: "finalized", success: false,
    call: { contract: "currency", function: "transfer", kwargs: { to: "bob", amount: 1 } },
    message: "Out of chi.", execution: { state: [] }
  };
  function recordActivity(activity: WalletTransactionActivity): Promise<void> {
    return vi.mocked(WalletController).mock.calls[0]![0].recordTransactionActivity!(activity);
  }

  it("uses execution scope and saves the observed outcome before notifying the popup", async () => {
    let finish!: () => void;
    storage("upsertLocalActivityTx").mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const recording = recordActivity(activity);

    expect(chromeFake.runtime.sendMessage).not.toHaveBeenCalled();
    expect(controller("getPopupState")).not.toHaveBeenCalled();
    const [key, hash, entry] = storage("upsertLocalActivityTx").mock.calls[0]!;
    expect([key, hash]).toEqual([networkKey, "HASH"]);
    expect(entry(undefined)).toMatchObject({
      tx_hash: "HASH", sender: "old-account", success: false, local: true, local_status: "finalized",
      payload: activity.call, result: { message: "Out of chi." }
    });

    finish();
    await recording;
    expect(chromeFake.runtime.sendMessage).toHaveBeenCalledExactlyOnceWith({
      type: "wallet_activity_changed", networkKey, txHash: "HASH", execution: { state: [] }
    });
  });

  it("retains private call details and their original timestamp when checking a recovered receipt", async () => {
    await recordActivity({ scope, txHash: "PRIVATE", status: "finalized", success: true });

    const [key, hash, entry] = storage("upsertLocalActivityTx").mock.calls[0]!;
    expect([key, hash]).toEqual([networkKey, "PRIVATE"]);
    expect(entry(undefined)).toBeUndefined();
    const previous = {
      tx_hash: "private", sender: scope.publicKey, contract: "con_native_shielded_pool", function: "pay",
      payload: { kwargs: {} }, created_at: "2026-01-01T00:00:00Z", local_status: "pending", success: false
    };
    expect(entry(previous)).toMatchObject({ ...previous, tx_hash: "PRIVATE", local_status: "finalized", success: true });
  });

  it("answers the dapp when writing the fallback and notifying the popup both fail", async () => {
    storage("upsertLocalActivityTx").mockRejectedValue(new Error("device is full"));
    chromeFake.runtime.sendMessage.mockRejectedValue(new Error("popup is closed"));
    const result = { status: "fulfilled", result: { submitted: true, txHash: "HASH" } };
    controller("startProviderRequest").mockImplementation(async () => {
      await recordActivity(activity);
      return result;
    });

    const { response } = await dispatch({
      type: "provider_request", requestId: "r2", origin: "https://dapp.example",
      request: { method: "xian_sendCall", params: [] }
    }, DAPP);
    expect(response).toEqual({ ok: true, result });
  });

  it("finishes recording without waiting for a popup reply", async () => {
    chromeFake.runtime.sendMessage.mockReturnValue(new Promise(() => {}));

    await expect(Promise.race([
      recordActivity(activity).then(() => "recorded"),
      new Promise(resolve => setTimeout(() => resolve("waiting for popup"), 0))
    ])).resolves.toBe("recorded");
  });
});

describe("approval window synchronization", () => {
  type RemovedListener = (windowId: number) => void;
  const windowRemoved = (): RemovedListener =>
    chromeFake.windows.onRemoved.addListener.mock.calls[0]![0] as RemovedListener;

  async function closeWindow(windowId: number): Promise<void> {
    chromeFake.windows.get.mockRejectedValue(new Error("gone"));
    windowRemoved()(windowId);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it("keeps approvals whose window is open and tracks that window", async () => {
    controller("listApprovalStates").mockResolvedValue([{ id: "a1", windowId: 11 }]);
    chromeFake.windows.getAll.mockResolvedValue([{ id: 11 }, {}]);

    await dispatch({ type: "wallet_lock" });
    expect(controller("dismissApproval")).not.toHaveBeenCalled();
    expect(chromeFake.windows.create).not.toHaveBeenCalled();

    await closeWindow(11);
    expect(controller("dismissApproval").mock.calls).toEqual([["a1"]]);
  });

  it("dismisses approvals whose window was closed", async () => {
    controller("listApprovalStates").mockResolvedValue([{ id: "a2", windowId: 12 }]);
    chromeFake.windows.getAll.mockResolvedValue([{ id: 99 }]);

    await dispatch({ type: "wallet_lock" });

    expect(controller("dismissApproval").mock.calls).toEqual([["a2"]]);
    expect(chromeFake.windows.create).not.toHaveBeenCalled();
  });

  it("opens and attaches a window for an approval without one", async () => {
    controller("listApprovalStates").mockResolvedValue([{ id: "a3" }]);
    chromeFake.windows.create.mockResolvedValue({ id: 22 });

    await dispatch({ type: "wallet_lock" });

    expect(chromeFake.windows.create.mock.calls).toEqual([
      [
        {
          url: `chrome-extension://${EXTENSION_ID}/approval.html?approvalId=a3`,
          type: "popup",
          width: 420,
          height: 640
        }
      ]
    ]);
    expect(controller("attachApprovalWindow").mock.calls).toEqual([["a3", 22]]);

    await closeWindow(22);
    expect(controller("dismissApproval").mock.calls).toEqual([["a3"]]);
  });

  it("leaves window-less approvals to the side panel", async () => {
    storage("loadWalletShellMode").mockResolvedValue("sidePanel");
    controller("listApprovalStates").mockResolvedValue([{ id: "a4" }]);

    await dispatch({ type: "wallet_lock" });

    expect(chromeFake.windows.create).not.toHaveBeenCalled();
    expect(controller("attachApprovalWindow")).not.toHaveBeenCalled();
  });

  it("forgets windows of approvals that are gone", async () => {
    controller("listApprovalStates").mockResolvedValue([{ id: "a5", windowId: 15 }]);
    chromeFake.windows.getAll.mockResolvedValue([{ id: 15 }]);
    await dispatch({ type: "wallet_lock" });
    controller("listApprovalStates").mockResolvedValue([]);
    await dispatch({ type: "wallet_lock" });

    await closeWindow(15);

    expect(controller("dismissApproval")).not.toHaveBeenCalled();
  });

  it("refreshes the badge after synchronizing", async () => {
    storage("listApprovalStates").mockResolvedValue([{ id: "a6" }]);

    await dispatch({ type: "wallet_lock" });
    await vi.waitFor(() => expect(chromeFake.action.setBadgeText).toHaveBeenCalledWith({ text: "1" }));
  });

  it("clears the badge when no approvals are pending", async () => {
    await dispatch({ type: "wallet_lock" });
    await vi.waitFor(() => expect(chromeFake.action.setBadgeText).toHaveBeenCalledWith({ text: "" }));
  });

  it("shares one synchronization between concurrent messages", async () => {
    let release: (approvals: unknown[]) => void = () => undefined;
    controller("listApprovalStates").mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );

    const first = dispatch({ type: "wallet_lock" });
    const second = dispatch({ type: "wallet_remove" });
    await vi.waitFor(() => expect(controller("listApprovalStates")).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    release([]);
    await Promise.all([first, second]);

    expect(controller("listApprovalStates")).toHaveBeenCalledTimes(1);
    expect(controller("lockWallet")).toHaveBeenCalledTimes(1);
    expect(controller("removeWallet")).toHaveBeenCalledTimes(1);
  });

  it("fails the message when an approval window cannot be opened, then recovers", async () => {
    controller("listApprovalStates").mockResolvedValueOnce([{ id: "a7" }]).mockResolvedValue([]);
    chromeFake.windows.create.mockResolvedValue({});

    const { response } = await dispatch({ type: "wallet_lock" });
    const retry = await dispatch({ type: "wallet_lock" });

    expect(response).toMatchObject({ ok: false, error: { message: "failed to open approval window" } });
    expect(controller("lockWallet")).toHaveBeenCalledTimes(1);
    expect(retry.response).toEqual({ ok: true, result: { from: "lockWallet" } });
  });
});

describe("approval requests from the wallet controller", () => {
  type RemovedListener = (windowId: number) => void;
  const requestApproval = async (approvalId: string): Promise<void> => {
    const options = vi.mocked(WalletController).mock.calls[0]![0];
    await options.onApprovalRequested!(approvalId, {} as ApprovalView);
  };

  async function closeWindow(windowId: number): Promise<void> {
    chromeFake.windows.get.mockRejectedValue(new Error("gone"));
    (chromeFake.windows.onRemoved.addListener.mock.calls[0]![0] as RemovedListener)(windowId);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it("opens, attaches and tracks an approval window in popup mode", async () => {
    storage("listApprovalStates").mockResolvedValue([{ id: "q1" }]);
    chromeFake.windows.create.mockResolvedValue({ id: 31 });

    await requestApproval("q1");

    expect(chromeFake.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: `chrome-extension://${EXTENSION_ID}/approval.html?approvalId=q1` })
    );
    expect(controller("attachApprovalWindow").mock.calls).toEqual([["q1", 31]]);
    expect(chromeFake.runtime.sendMessage).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(chromeFake.action.setBadgeText).toHaveBeenCalledWith({ text: "1" }));
    await closeWindow(31);
    expect(controller("dismissApproval").mock.calls).toEqual([["q1"]]);
  });

  it("shows the approval inline in an open side panel", async () => {
    storage("loadWalletShellMode").mockResolvedValue("sidePanel");

    await requestApproval("q2");

    expect(chromeFake.runtime.sendMessage.mock.calls).toEqual([[{ type: "approval_notify", approvalId: "q2" }]]);
    expect(chromeFake.windows.create).not.toHaveBeenCalled();
  });

  it("falls back to a tracked window when the side panel is closed", async () => {
    storage("loadWalletShellMode").mockResolvedValue("sidePanel");
    chromeFake.runtime.sendMessage.mockRejectedValue(new Error("no receiver"));
    chromeFake.windows.create.mockResolvedValue({ id: 32 });

    await requestApproval("q3");

    expect(controller("attachApprovalWindow").mock.calls).toEqual([["q3", 32]]);
    await closeWindow(32);
    expect(controller("dismissApproval").mock.calls).toEqual([["q3"]]);
  });

  it("rejects when the browser returns no approval window", async () => {
    chromeFake.windows.create.mockResolvedValue(undefined);

    await expect(requestApproval("q5")).rejects.toThrow("failed to open approval window");
  });

  it("rejects when the approval window cannot be opened", async () => {
    chromeFake.windows.create.mockResolvedValue({ id: "not-a-number" });

    await expect(requestApproval("q4")).rejects.toThrow("failed to open approval window");
    expect(controller("attachApprovalWindow")).not.toHaveBeenCalled();
  });
});
