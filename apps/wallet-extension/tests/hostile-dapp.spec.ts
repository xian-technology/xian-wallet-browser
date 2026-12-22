import { expect, test, type Page } from "@playwright/test";

import {
  cleanupExtension,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startDappServer,
  startMockRpcServer,
  waitForInjectedProvider
} from "./helpers";

type Outcome = { status: "fulfilled" | "rejected" | "waiting"; message?: string };

/** Sends requests as a page would; "waiting" once the wallet asks the user instead of answering. */
async function pageRequest(page: Page, body: string): Promise<Outcome> {
  return page.evaluate(async (source) => {
    const provider = (window as unknown as { xian: { provider: { request(request: unknown): Promise<unknown> } } }).xian.provider;
    const request = new Function(`return (${source})`)() as unknown;
    const waiting = new Promise<{ status: "waiting" }>((resolve) =>
      setTimeout(() => resolve({ status: "waiting" }), 4_000));
    const answer = provider.request(request).then(
      () => ({ status: "fulfilled" as const }),
      (error: Error) => ({ status: "rejected" as const, message: error.message }));
    return Promise.race([answer, waiting]);
  }, body);
}

async function approvePending(popup: Page, trust?: "exact"): Promise<void> {
  const pending = async () => (await popup.evaluate(async () => {
    const stored = await chrome.storage.local.get("xianWalletShellState");
    return Object.keys((stored.xianWalletShellState as { approvals: Record<string, unknown> }).approvals);
  }))[0];
  await expect.poll(pending).toBeTruthy();
  await sendRuntimeMessage(popup, { type: "approval_resolve", approvalId: await pending(), approved: true, trust });
}

test("a page cannot fill the wallet's storage or slip a transfer past an exact trust rule", async () => {
  const rpc = await startMockRpcServer({ chainId: "xian-local", chiRate: 25, chiEstimate: 498, nextNonce: 12 });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Mock local node",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    const page = await context.newPage();
    await page.goto(dapp.url);
    await waitForInjectedProvider(page);

    // An unconnected page: 12 requests of 1 MB each, answered without a prompt.
    const usedBytes = () => popup.evaluate(() => chrome.storage.local.getBytesInUse(null));
    const before = await usedBytes();
    for (let index = 0; index < 12; index += 1) {
      await pageRequest(page, `{ method: "xian_accounts", params: ["x".repeat(1_000_000)] }`);
    }
    expect(await usedBytes() - before).toBeLessThan(10_000);

    const connect = pageRequest(page, `{ method: "xian_requestAccounts" }`);
    await approvePending(popup);
    expect(await connect).toMatchObject({ status: "fulfilled" });

    const transfer = (to: string, amount: string) =>
      `{ contract: "currency", function: "transfer", kwargs: { to: "${to}", amount: "${amount}" }, chi: 500 }`;
    const trusted = `{ method: "xian_sendCall", params: [{ intent: ${transfer("bob", "5")} }] }`;
    const first = pageRequest(page, trusted);
    await approvePending(popup, "exact");
    expect(await first).toMatchObject({ status: "fulfilled" });
    expect(await pageRequest(page, trusted)).toMatchObject({ status: "fulfilled" });

    const broadcasts = () => rpc.requests.filter((entry) => entry === "JSON-RPC broadcast_tx_sync").length;
    const sent = broadcasts();
    expect(sent).toBe(2);
    expect(await pageRequest(page, `{ method: "xian_sendCall", params: [Object.assign(
      { intent: Object.assign([], ${transfer("mallory", "5000")}) }, ${transfer("bob", "5")})] }`
    )).toMatchObject({ status: "rejected", message: "provider request contains an unsupported value" });
    expect(broadcasts()).toBe(sent);
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await rpc.close();
  }
});
