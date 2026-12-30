import { expect, test } from "@playwright/test";
import type { StoredWalletState } from "@xian-tech/wallet-core";
import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

test("unlocks a current vault without replacing its encrypted record", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();
  const password = "correct horse battery", node = await startMockRpcServer();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, password, node);
    await sendRuntimeMessage(popup, { type: "wallet_lock" });
    const envelope = await popup.evaluate(async () =>
      (await chrome.storage.local.get("xianWalletShellState")).xianWalletShellState
    ) as { wallet: StoredWalletState };
    const unlocked = await sendRuntimeMessage<{ publicKey: string; unlocked: boolean }>(popup, {
      type: "wallet_unlock", password
    });
    expect(unlocked).toMatchObject({ publicKey: envelope.wallet.publicKey, unlocked: true });
    const stored = await popup.evaluate(async () =>
      (await chrome.storage.local.get("xianWalletShellState")).xianWalletShellState.wallet
    ) as StoredWalletState;
    expect(stored.walletEncryptionIterations).toBe(600_000);
    // The open popup may refresh a balance in between, which notes when it looked.
    expect({ ...stored, assetNetworkStates: null }).toEqual({ ...envelope.wallet, assetNetworkStates: null });
    await sendRuntimeMessage(popup, { type: "wallet_lock" });
    await expect(sendRuntimeMessage(popup, { type: "wallet_unlock", password })).resolves.toMatchObject({
      publicKey: envelope.wallet.publicKey, unlocked: true
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
