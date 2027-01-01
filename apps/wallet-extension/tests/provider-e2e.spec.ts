import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PopupState } from "@xian-tech/wallet-core";

import { activityNetworkKey } from "../src/shared/activity";
import {
  cleanupExtension,
  connect,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  openSettings,
  sendRuntimeMessage,
  startDappServer,
  startMockRpcServer,
  waitForApprovalPage,
  waitForInjectedProvider
} from "./helpers";

async function installProviderEventLog(page: Page): Promise<void> {
  await page.evaluate(() => {
    const provider = (
      window as typeof window & {
        xian?: { provider?: { on(event: string, listener: (...args: unknown[]) => void): void } };
        __xianEventLog?: Array<{ event: string; args: unknown[] }>;
      }
    ).xian?.provider;

    if (!provider) {
      throw new Error("window.xian.provider is not available");
    }

    const events: Array<{ event: string; args: unknown[] }> = [];
    (window as typeof window & { __xianEventLog: typeof events }).__xianEventLog = events;

    for (const event of ["connect", "accountsChanged", "chainChanged", "disconnect"]) {
      provider.on(event, (...args: unknown[]) => {
        events.push({ event, args });
      });
    }
  });
}

async function readProviderEventLog(
  page: Page
): Promise<Array<{ event: string; args: unknown[] }>> {
  return page.evaluate(
    () =>
      (
        window as typeof window & {
          __xianEventLog?: Array<{ event: string; args: unknown[] }>;
        }
      ).__xianEventLog ?? []
  );
}

async function expectLatestChainChange(page: Page, chainId: string): Promise<void> {
  // Switching networks can also change the address, emitting accountsChanged next.
  await expect.poll(async () => {
    const events = await readProviderEventLog(page);
    return events.filter(({ event }) => event === "chainChanged").at(-1)?.args;
  }).toEqual([chainId]);
}

async function setUnlockedSessionExpiry(
  page: Page,
  expiresAt: number
): Promise<void> {
  await page.evaluate((nextExpiresAt) => {
    const sessionKey = "xianWalletShellSession";
    return new Promise<void>((resolve, reject) => {
      chrome.storage.session.get([sessionKey], (result) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        const session = result[sessionKey] as { expiresAt?: number } | undefined;
        if (!session) {
          reject(new Error("missing unlocked session"));
          return;
        }
        chrome.storage.session.set(
          {
            [sessionKey]: {
              ...session,
              expiresAt: nextExpiresAt
            }
          },
          () => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            resolve();
          }
        );
      });
    });
  }, expiresAt);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const scrollWidth = Math.max(
      document.documentElement.scrollWidth,
      document.body.scrollWidth
    );
    return { viewportWidth, scrollWidth };
  });

  expect(
    overflow.scrollWidth,
    `expected scroll width ${overflow.scrollWidth}px to fit inside viewport ${overflow.viewportWidth}px`
  ).toBeLessThanOrEqual(overflow.viewportWidth);
}

async function startInjectedProviderRequest(
  page: Page,
  requestKey: string,
  request: Record<string, unknown>
): Promise<void> {
  await page.evaluate(
    ({ key, payload }) => {
      const win = window as typeof window & {
        xian?: { provider?: { request(args: unknown): Promise<unknown> } };
        __xianRequestResults?: Record<string, unknown>;
      };

      const results = win.__xianRequestResults ?? {};
      win.__xianRequestResults = results;
      results[key] = { status: "pending" };

      const provider = win.xian?.provider;
      if (!provider) {
        results[key] = {
          status: "rejected",
          error: {
            name: "Error",
            message: "window.xian.provider is not available"
          }
        };
        return;
      }

      void provider.request(payload).then(
        (result) => {
          results[key] = {
            status: "fulfilled",
            result
          };
        },
        (error) => {
          const candidate = error as {
            name?: unknown;
            message?: unknown;
            code?: unknown;
          };

          results[key] = {
            status: "rejected",
            error: {
              name: typeof candidate.name === "string" ? candidate.name : "Error",
              message:
                typeof candidate.message === "string"
                  ? candidate.message
                  : String(error),
              code: typeof candidate.code === "number" ? candidate.code : undefined
            }
          };
        }
      );
    },
    { key: requestKey, payload: request }
  );
}

async function waitForInjectedProviderResult(
  page: Page,
  requestKey: string
): Promise<
  | { status: "fulfilled"; result: unknown }
  | { status: "rejected"; error: { name: string; message: string; code?: number } }
> {
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          (
            window as typeof window & {
              __xianRequestResults?: Record<string, { status?: string }>;
            }
          ).__xianRequestResults?.[key]?.status ?? "pending",
        requestKey
      )
    )
    .not.toBe("pending");

  return page.evaluate(
    (key) =>
      (
        window as typeof window & {
          __xianRequestResults?: Record<string, unknown>;
        }
      ).__xianRequestResults?.[key] as
        | { status: "fulfilled"; result: unknown }
        | {
            status: "rejected";
            error: { name: string; message: string; code?: number };
          },
    requestKey
  );
}

async function popupActivityKey(page: Page, expectedChain: string): Promise<string> {
  const state = await sendRuntimeMessage<PopupState>(page, { type: "wallet_get_popup_state" });
  expect(state.configuredChainId).toBe(expectedChain);
  if (!state.publicKey) throw new Error("Missing active account for Activity");
  return activityNetworkKey(state, state.publicKey);
}

async function readLocalActivityTxs(
  page: Page,
  networkKey: string
): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(
    (key) =>
      new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        chrome.storage.local.get("xianWalletLocalActivity", (result) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          const store = result.xianWalletLocalActivity as
            | Record<string, Array<Record<string, unknown>>>
            | undefined;
          resolve(store?.[key] ?? []);
        });
      }),
    networkKey
  );
}

test("isolates browser fixtures from a developer node at the default RPC", async () => {
  const { context, userDataDir } = await launchExtension();
  try {
    const [worker] = context.serviceWorkers();
    const blocked = await worker!.evaluate(async () => {
      const errors: string[] = [];
      try { await fetch("http://127.0.0.1:26657/status"); }
      catch (error) { errors.push(String(error)); }
      try { new WebSocket("ws://127.0.0.1:26657/websocket"); }
      catch (error) { errors.push(String(error)); }
      return errors;
    });
    expect(blocked).toEqual([
      "TypeError: Browser fixtures require a dedicated mock RPC.",
      "TypeError: Browser fixtures require a dedicated mock RPC."
    ]);
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("approves connect and send-call requests through the injected provider bridge", async () => {
  const rpc = await startMockRpcServer({
    chainId: "xian-local",
    chiRate: 25,
    // 498 simulated + the 2-chi margin = 500 supplied.
    chiEstimate: 498,
    nextNonce: 12
  });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");

    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Mock local node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url
    });

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);
    await installProviderEventLog(dappPage);

    const connectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "connect", {
      method: "xian_requestAccounts"
    });
    const connectApproval = await waitForApprovalPage(context, connectExistingPages);
    await expect(connectApproval.getByText("Connect wallet")).toBeVisible();
    const connectClose = connectApproval.waitForEvent("close");
    await connectApproval.getByRole("button", { name: "Connect" }).click();
    await connectClose;

    const connectResult = await waitForInjectedProviderResult(dappPage, "connect");
    expect(connectResult).toEqual({
      status: "fulfilled",
      result: [expect.any(String)]
    });
    const [account] =
      connectResult.status === "fulfilled" && Array.isArray(connectResult.result)
        ? (connectResult.result as string[])
        : [];
    expect(account).toMatch(/^[a-f0-9]{64}$/);

    await startInjectedProviderRequest(dappPage, "wrong-sender", {
      method: "xian_sendCall",
      params: [{ intent: {
        contract: "currency", function: "transfer", kwargs: { to: "bob", amount: "5" },
        expectedSender: "0".repeat(64)
      } }]
    });
    expect(await waitForInjectedProviderResult(dappPage, "wrong-sender")).toMatchObject({
      status: "rejected",
      error: { code: 4100, message: expect.stringContaining("expected sender") }
    });
    expect(rpc.requests).not.toContain("JSON-RPC broadcast_tx_sync");

    await expect
      .poll(() => readProviderEventLog(dappPage))
      .toEqual([
        { event: "connect", args: [{ chainId: rpc.chainId }] },
        { event: "accountsChanged", args: [[account]] },
        { event: "chainChanged", args: [rpc.chainId] }
      ]);

    const sendExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "send-call", {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            expectedSender: account,
            contract: "currency",
            function: "transfer",
            kwargs: {
              to: "bob",
              amount: "5"
            }
          }
        }
      ]
    });
    const sendApproval = await waitForApprovalPage(context, sendExistingPages);
    await expect(sendApproval.getByText("Send contract call")).toBeVisible();
    // The intent carries no chi, so the wallet supplies the simulated 498
    // chi plus the 2-chi margin: 500 chi (20 XIAN at 25 chi/XIAN).
    await expect(sendApproval.getByText("500 (~20 XIAN)")).toBeVisible();
    await expect(
      sendApproval
        .locator(".s-row", { hasText: "Contract" })
        .locator(".s-row-val")
    ).not.toHaveClass(/mono/);
    await sendApproval.locator('[data-trust="exact"]').check({ force: true });
    const sendClose = sendApproval.waitForEvent("close");
    await sendApproval.getByRole("button", { name: "Approve call" }).click();
    await sendClose;

    const submission = await waitForInjectedProviderResult(dappPage, "send-call");
    expect(submission).toEqual({
      status: "fulfilled",
      result: expect.objectContaining({
        admission: "accepted",
        txHash: rpc.broadcastHashes[0],
        status: "pending",
        nonce: 12,
        chiSupplied: 500
      })
    });
    expect(submission).not.toHaveProperty("result.accepted");

    expect(rpc.requests).toEqual(
      expect.arrayContaining([
        "GET /status",
        expect.stringContaining("POST /abci_query?path=%22%2Fsimulate_tx%2F"),
        expect.stringContaining("POST /abci_query?path=%22%2Fget_next_nonce%2F"),
        "JSON-RPC broadcast_tx_sync"
      ])
    );

    const autoSendRequest = {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            expectedSender: account,
            contract: "currency",
            function: "transfer",
            kwargs: {
              to: "bob",
              amount: "5"
            },
            chi: 500
          }
        }
      ]
    };
    await Promise.all([
      startInjectedProviderRequest(
        dappPage,
        "auto-send-call-1",
        autoSendRequest
      ),
      startInjectedProviderRequest(
        dappPage,
        "auto-send-call-2",
        autoSendRequest
      )
    ]);

    const autoSendResults = await Promise.all([
      waitForInjectedProviderResult(dappPage, "auto-send-call-1"),
      waitForInjectedProviderResult(dappPage, "auto-send-call-2")
    ]);
    expect(autoSendResults).toEqual(expect.arrayContaining([
      {
        status: "fulfilled",
        result: expect.objectContaining({
          admission: "accepted",
          txHash: rpc.broadcastHashes[1],
          chiSupplied: 500
        })
      },
      {
        status: "fulfilled",
        result: expect.objectContaining({
          admission: "accepted",
          txHash: rpc.broadcastHashes[2],
          chiSupplied: 500
        })
      }
    ]));
    expect(
      autoSendResults
        .map((entry) =>
          entry.status === "fulfilled"
            ? Number((entry.result as { nonce?: unknown }).nonce)
            : Number.NaN
        )
        .sort((left, right) => left - right)
    ).toEqual([13, 14]);

    const changedExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "changed-send-call", {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: {
              to: "carol",
              amount: 9007199254740993n
            },
            chi: 500
          }
        }
      ]
    });
    const changedApproval = await waitForApprovalPage(context, changedExistingPages);
    await expect(changedApproval.getByText("Send contract call")).toBeVisible();
    const changedClose = changedApproval.waitForEvent("close");
    await changedApproval.getByRole("button", { name: "Approve call" }).click();
    await changedClose;

    expect(await waitForInjectedProviderResult(dappPage, "changed-send-call")).toEqual({
      status: "fulfilled",
      result: expect.objectContaining({
        admission: "accepted",
        txHash: rpc.broadcastHashes[3],
        nonce: 15,
        chiSupplied: 500
      })
    });

    const networkKey = await popupActivityKey(popup, rpc.chainId);

    await expect
      .poll(() => readLocalActivityTxs(popup, networkKey))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          tx_hash: rpc.broadcastHashes[3],
          sender: account,
          contract: "currency",
          function: "transfer",
          success: true,
          local: true,
          local_status: "accepted",
          payload: expect.objectContaining({
            kwargs: {
              to: "carol",
              amount: { __xianType: "bigint", value: "9007199254740993" }
            }
          })
        })
      ]));
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await rpc.close();
  }
});

test("switches an open popup to the locked screen when the unlocked session expires", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await expect(popup.getByRole("button", { name: "Settings" })).toBeVisible();

    await setUnlockedSessionExpiry(popup, Date.now() + 250);

    await popup.reload();

    await expect(
      popup.getByRole("button", { name: "Unlock" })
    ).toBeVisible({ timeout: 3_000 });
    await expect(
      popup.getByText("Wallet is locked.")
    ).toBeVisible();
    await expect(
      popup.getByRole("button", { name: "Settings" })
    ).toHaveCount(0);
    await expect
      .poll(() =>
        sendRuntimeMessage<{ hasWallet: boolean; unlocked: boolean }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        hasWallet: true,
        unlocked: false
      });
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("reconciles a stale open popup to the locked screen when the session changes", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");

    await popup.getByRole("button", { name: "Home" }).click();
    await expect(popup.locator("[data-go-send]")).toBeVisible();

    await setUnlockedSessionExpiry(popup, Date.now() - 1_000);

    await expect(
      popup.getByRole("button", { name: "Unlock" })
    ).toBeVisible({ timeout: 3_000 });
    await expect(popup.getByText("Wallet is locked.")).toBeVisible();
    await expect(popup.locator("[data-max-amount]")).toHaveCount(0);
    await expect
      .poll(() =>
        sendRuntimeMessage<{ hasWallet: boolean; unlocked: boolean }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        hasWallet: true,
        unlocked: false
      });
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("keeps home and receive views inside the compact wallet width", async () => {
  const rpc = await startMockRpcServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await popup.setViewportSize({ width: 360, height: 600 });
    await createWalletInPopup(popup, "correct horse battery");

    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Receive fixture",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    await popup.reload();
    await popup.getByRole("button", { name: "Home" }).click();
    await expect(popup.locator("[data-go-send]")).toBeVisible();
    await expectNoHorizontalOverflow(popup);

    await popup.getByRole("button", { name: "Receive", exact: true }).click();
    await expect(popup.getByText("Your Xian address")).toBeVisible();
    await expectNoHorizontalOverflow(popup);

  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("sends to the canonical recipient and shows linked notifications after direct wallet send", async () => {
  const rpc = await startMockRpcServer({
    balances: { currency: "100" },
    chainId: "xian-local",
    chiRate: 25,
    chiEstimate: 500,
    nextNonce: 12
  });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Mock local node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url
    });
    await popup.reload();

    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("B".repeat(64));
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review" }).click();

    await expect(popup.getByText("Transaction summary")).toBeVisible();
    await popup.getByRole("button", { name: "Send Transaction" }).click();

    const toast = popup.locator(".flash-toast");
    await expect(toast).toContainText("Transaction sent.");
    const expectedTxHref = `${rpc.url}/explorer/tx/${rpc.broadcastHashes[0]}`;
    await expect(
      toast.getByRole("link", { name: /View transaction/ })
    ).toHaveAttribute("href", expectedTxHref);
    await expect(popup.getByText("TX Hash")).toHaveCount(0);
    await expect(
      popup.getByRole("button", { name: "New Transaction" })
    ).toHaveCount(0);
    await expect(popup.locator("[data-go-send]")).toBeVisible();

    await expect(toast).toContainText("Transaction finalized.", {
      timeout: 4_000
    });
    await expect(
      toast.getByRole("link", { name: /View transaction/ })
    ).toHaveAttribute("href", expectedTxHref);
    expect(rpc.requests).toEqual(
      expect.arrayContaining([
        "JSON-RPC broadcast_tx_sync",
        expect.stringContaining("/tx?hash=")
      ])
    );
    // The simulated 500 chi plus the 2-chi margin.
    expect(rpc.broadcastTransactions).toHaveLength(1);
    expect(rpc.broadcastTransactions[0]?.payload).toMatchObject({
      chi_supplied: 502,
      kwargs: { to: "b".repeat(64) }
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("reports a direct send that ran out of chi as a state change, not a success", async () => {
  const rpc = await startMockRpcServer({
    balances: { currency: "100" },
    chainId: "xian-local",
    chiRate: 25,
    chiEstimate: 500,
    nextNonce: 12,
    broadcastDeliverCode: 1,
    broadcastLog: "Out of chi."
  });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Mock local node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url
    });
    await popup.reload();

    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("b".repeat(64));
    await popup.locator("#simple-amount").fill("1");
    await popup.getByRole("button", { name: "Review" }).click();
    await popup.getByRole("button", { name: "Send Transaction" }).click();

    const toast = popup.locator(".flash-toast");
    await expect(toast).toContainText("Transaction failed.", { timeout: 4_000 });
    await expect(toast).toContainText("the chain state changed since the estimate");
    await expect(popup.getByText("Transaction summary")).toBeVisible();
    const networkKey = await popupActivityKey(popup, rpc.chainId);
    await expect.poll(() => readLocalActivityTxs(popup, networkKey)).toEqual([
      expect.objectContaining({ tx_hash: rpc.broadcastHashes[0], local_status: "finalized", success: false })
    ]);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

async function openDirectSend(
  rpc: Awaited<ReturnType<typeof startMockRpcServer>>
): Promise<{ popup: Page; context: BrowserContext; userDataDir: string }> {
  const { context, extensionId, userDataDir } = await launchExtension();
  const popup = await openExtensionPage(context, extensionId, "popup.html");
  await createWalletInPopup(popup, "correct horse battery");
  await sendRuntimeMessage(popup, {
    type: "wallet_update_settings",
    networkName: "Mock local node",
    expectedChainId: rpc.chainId,
    rpcUrl: rpc.url,
    dashboardUrl: rpc.url
  });
  await popup.reload();

  await popup.locator("[data-go-send]").click();
  return { popup, context, userDataDir };
}

async function reviewDirectSend(
  rpc: Awaited<ReturnType<typeof startMockRpcServer>>,
  amount: string
): ReturnType<typeof openDirectSend> {
  const opened = await openDirectSend(rpc);
  await opened.popup.locator("#simple-to").fill("b".repeat(64));
  await opened.popup.locator("#simple-amount").fill(amount);
  await opened.popup.getByRole("button", { name: "Review" }).click();
  return opened;
}

test("broadcasts once when send is pressed twice while checking the wallet lock", async () => {
  const rpc = await startMockRpcServer({ balances: { currency: "100" }, chiRate: 25, chiEstimate: 500 });
  const { popup, context, userDataDir } = await reviewDirectSend(rpc, "1");
  try {
    await popup.locator("[data-send-tx]").evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(popup.locator(".flash-toast")).toContainText("Transaction finalized.");
    expect(rpc.broadcastTransactions).toHaveLength(1);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("shows a typed comma as a point and refuses a pasted thousand", async () => {
  const rpc = await startMockRpcServer({ balances: { currency: "100" }, chiRate: 25, chiEstimate: 500 });
  const { popup, context, userDataDir } = await openDirectSend(rpc);
  try {
    const amount = popup.locator("#simple-amount");
    await amount.pressSequentially("1,5");
    await expect(amount).toHaveValue("1.5");

    const copied = popup.locator("#simple-to");
    await copied.fill("1,000");
    await copied.press("ControlOrMeta+a");
    await copied.press("ControlOrMeta+x");
    await amount.press("ControlOrMeta+a");
    await amount.press("ControlOrMeta+v");
    await expect(amount).toHaveValue("1,000");
    await copied.fill("b".repeat(64));
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Use a point for decimals, like 1.5, and no commas.");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("does not offer to resend a pending transfer from the same review", async () => {
  const rpc = await startMockRpcServer({
    balances: { currency: "100" }, chiRate: 25, chiEstimate: 500, loseBroadcastAndReceipt: true
  });
  const { popup, context, userDataDir } = await reviewDirectSend(rpc, "1");
  try {
    await popup.getByRole("button", { name: "Send Transaction" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction pending.", { timeout: 45_000 });
    expect(rpc.broadcastTransactions).toHaveLength(1);
    expect(rpc.requests.some(request => request.includes("/tx?hash="))).toBe(true);
    await expect(popup.locator("[data-send-tx]")).toHaveCount(0, { timeout: 1000 });
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("requires a fresh direct-send review after another wallet page changes the network", async () => {
  const first = await startMockRpcServer({ chiRate: 20, chiEstimate: 100, balances: { currency: "100" } });
  const second = await startMockRpcServer({ chiRate: 20, chiEstimate: 100 });
  const { popup, context, userDataDir } = await reviewDirectSend(first, "1");
  try {
    await expect(popup.getByText("Transaction summary")).toBeVisible();
    const settings = await openExtensionPage(context, new URL(popup.url()).host, "popup.html");
    await sendRuntimeMessage(settings, {
      type: "wallet_update_settings", networkName: "Changed network",
      expectedChainId: second.chainId, rpcUrl: second.url, dashboardUrl: second.url
    });
    await expect(popup.locator("[data-send-tx]")).toHaveCount(0);
    await expect(popup.getByRole("button", { name: "Review", exact: true })).toBeVisible();
    expect([...first.requests, ...second.requests].some((entry) => entry.includes("broadcast_tx"))).toBe(false);
  } finally {
    await cleanupExtension(context, userDataDir);
    await first.close();
    await second.close();
  }
});

test("refuses a direct send whose simulation fails, before signing", async () => {
  const rpc = await startMockRpcServer({
    chiRate: 20,
    chiEstimate: 130,
    simulationFailure: "AssertionError('Not enough coins to send.')"
  });
  const { popup, context, userDataDir } = await reviewDirectSend(rpc, "5");

  try {
    await expect(popup.locator(".flash-toast")).toContainText(
      "This transaction would fail: Not enough coins to send."
    );
    await expect(popup.getByText("Transaction summary")).toHaveCount(0);
    expect(rpc.requests.some((request) => request.includes("broadcast_tx"))).toBe(false);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("free Max sends the entire XIAN balance and respects the chain limit", async () => {
  const rpc = await startMockRpcServer({
    balances: { currency: "100" }, chiRate: 20, chiEstimate: 255, feeMode: "free_metered", maxTxChi: 256
  });
  const { popup, context, userDataDir } = await openDirectSend(rpc);
  try {
    await popup.locator("#simple-to").fill("b".repeat(64));
    await popup.locator("[data-max-amount]").click();
    await expect(popup.locator("#simple-amount")).toHaveValue("100");
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.getByText("255 (0 XIAN)")).toBeVisible();
    await expect(popup.getByText("256 (0 XIAN)")).toBeVisible();
    await popup.locator("[data-send-tx]").click();
    await expect.poll(() => rpc.broadcastTransactions.length).toBe(1);
    expect(rpc.broadcastTransactions[0]?.payload.chi_supplied).toBe(256);
    expect(String(rpc.broadcastTransactions[0]?.payload.kwargs.amount)).toBe("100");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("Max never assumes a free network while the policy is unavailable", async () => {
  const rpc = await startMockRpcServer({ balances: { currency: "100" }, chiEstimate: 255 });
  const { popup, context, userDataDir } = await openDirectSend(rpc);
  try {
    await popup.locator("#simple-to").fill("b".repeat(64));
    await popup.locator("[data-max-amount]").click();
    await expect(popup.locator("#simple-amount")).toHaveValue("100");
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Max needs the network fee policy");
    await expect(popup.locator("[data-send-tx]")).toHaveCount(0);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("refuses a XIAN send that leaves no balance for the fee, and takes the fee out of Max", async () => {
  const rpc = await startMockRpcServer({
    chiRate: 20,
    chiEstimate: 255,
    legacySimulation: true,
    balances: { currency: "100" }
  });
  const { popup, context, userDataDir } = await reviewDirectSend(rpc, "100");

  try {
    await expect(popup.locator(".flash-toast")).toContainText(
      "The amount plus the network fee (12.85 XIAN) exceeds your XIAN balance. You can spend at most 87.1 XIAN."
    );
    await expect(popup.getByText("Transaction summary")).toHaveCount(0);

    await popup.locator("[data-max-amount]").click();
    await popup.getByRole("button", { name: "Review" }).click();
    await expect(popup.getByText("Transaction summary")).toBeVisible();
    await expect(popup.locator("#app")).toContainText("87.1 XIAN");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("picking another token stops the review that is being prepared", async () => {
  const rpc = await startMockRpcServer({ chiRate: 20, chiEstimate: 255, balances: { currency: "100", con_usdc: "50" } });
  const { popup, context, userDataDir } = await reviewDirectSend(rpc, "1");

  try {
    await expect(popup.getByText("Transaction summary")).toBeVisible();
    await sendRuntimeMessage(popup, { type: "wallet_track_asset", asset: { contract: "con_usdc", symbol: "USDC" } });
    await popup.reload();
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-to").fill("b".repeat(64));
    await popup.locator("#simple-amount").fill("1");
    // The node takes its time to look up the recipient for the first review.
    await popup.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (...args: unknown[]) => void;
      let answer: (() => void) | undefined;
      Object.assign(window, { answerLookup: () => answer!() });
      Object.assign(chrome.runtime, {
        sendMessage: (message: { type: string }, ...rest: unknown[]) => {
          if (message.type === "wallet_lookup_account" && !answer) answer = () => send(message, ...rest);
          else send(message, ...rest);
        }
      });
    });
    const review = popup.getByRole("button", { name: "Review", exact: true });
    await review.click();
    await expect(popup.getByRole("button", { name: "Estimating the fee" })).toBeDisabled();
    await popup.locator("[data-toggle-token-picker]").click();
    await popup.locator('[data-pick-token="con_usdc"]').click();
    // Well before the 15 seconds after which a review gives up by itself.
    await expect(review).toBeEnabled({ timeout: 5_000 });
    await popup.evaluate(() => (window as unknown as { answerLookup(): void }).answerLookup());
    await popup.waitForTimeout(1_000);
    await expect(popup.getByText("Transaction summary")).toHaveCount(0);

    await review.click();
    await expect(popup.getByText("Transaction summary")).toBeVisible();
    await expect(popup.locator("#app")).toContainText("con_usdc");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("locks the wallet when the header lock button is clicked", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");

    await popup.getByRole("button", { name: "Lock wallet" }).click();

    await expect(popup.getByRole("button", { name: "Unlock" })).toBeVisible();
    await expect(popup.getByText("Wallet is locked.")).toBeVisible();
    await expect
      .poll(() =>
        sendRuntimeMessage<{ hasWallet: boolean; unlocked: boolean }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        hasWallet: true,
        unlocked: false
      });
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("returns to setup after removing the wallet from settings", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");

    await openSettings(popup, "Remove wallet");
    await popup.locator("[data-confirm-remove]").click();

    await expect(
      popup.getByRole("button", { name: "Create wallet" })
    ).toBeVisible();
    await expect(popup.getByRole("button", { name: "Unlock" })).toHaveCount(0);
    await expect
      .poll(() =>
        sendRuntimeMessage<{ hasWallet: boolean; unlocked: boolean }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        hasWallet: false,
        unlocked: false
      });
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("imports a wallet backup from file pickers", async ({}, testInfo) => {
  const first = await launchExtension();
  let backup: Record<string, unknown> | null = null;

  try {
    const popup = await openExtensionPage(
      first.context,
      first.extensionId,
      "popup.html"
    );
    await createWalletInPopup(popup, "correct horse battery");
    backup = await sendRuntimeMessage<Record<string, unknown>>(popup, {
      type: "wallet_export",
      password: "backup password"
    });

    const backupFilePath = testInfo.outputPath("xian-wallet-backup.json");
    await writeFile(backupFilePath, JSON.stringify(backup, null, 2), "utf8");

    await openSettings(popup, "Encrypted backup");
    await popup.getByText("Replace this wallet with a backup").click();
    await popup.locator("#import-backup-password").fill("backup password");
    await popup.locator("#import-backup-file").setInputFiles(backupFilePath);
    await expect(popup.locator("#import-backup-json")).toHaveValue(
      JSON.stringify(backup, null, 2)
    );
    await popup.locator("[data-confirm-import-backup]").click();
    await connect(popup);
    await expect(popup.getByRole("button", { name: "Lock wallet" })).toBeVisible();
  } finally {
    await cleanupExtension(first.context, first.userDataDir);
  }
  if (!backup) {
    throw new Error("backup export did not complete");
  }
  const backupFilePath = testInfo.outputPath("xian-wallet-backup.json");

  const second = await launchExtension();

  try {
    const popup = await openExtensionPage(
      second.context,
      second.extensionId,
      "popup.html"
    );
    await expect(
      popup.getByRole("button", { name: "Create wallet" })
    ).toBeVisible();

    // Chrome's enhanced spell check would send a typed seed or key to its server.
    await popup.getByRole("button", { name: "I already have a wallet" }).click();
    for (const [mode, field] of [["Recovery phrase", "#setup-mnemonic"], ["Private key", "#setup-private-key"]] as const) {
      await popup.getByRole("button", { name: mode }).click();
      await expect(popup.locator(field)).toHaveAttribute("spellcheck", "false");
      await expect(popup.locator(field)).toHaveAttribute("autocomplete", "off");
      await popup.getByRole("button", { name: "Back", exact: true }).click();
    }

    await popup.getByRole("button", { name: "Backup file" }).click();
    await popup.getByLabel("Backup password").fill("backup password");
    await popup.locator("#setup-backup-file").setInputFiles(backupFilePath);
    await expect(popup.locator("#setup-backup-json")).toHaveValue(
      JSON.stringify(backup, null, 2)
    );
    await popup.getByRole("button", { name: "Import backup" }).click();
    await connect(popup);

    await expect(popup.getByRole("button", { name: "Lock wallet" })).toBeVisible();
    await expect
      .poll(() =>
        sendRuntimeMessage<{ hasWallet: boolean; unlocked: boolean }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        hasWallet: true,
        unlocked: true
      });
  } finally {
    await cleanupExtension(second.context, second.userDataDir);
  }
});

test("keeps settings position when actions re-render and updates auto-lock expiry", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await openSettings(popup);
    const remove = popup.getByRole("button", { name: "Remove wallet" });
    await expect(remove).toBeVisible();

    const content = popup.locator(".wallet-content");
    const before = await content.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(before).toBeGreaterThan(100);

    await remove.click();
    await expect(popup.locator("[data-confirm-remove]")).toBeVisible();
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await expect
      .poll(() => content.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before - 120);

    const autoLock = popup.locator("[data-toggle-auto-lock]");
    await expect(autoLock).toHaveAttribute("aria-checked", "true");
    await autoLock.click();
    await expect(autoLock).toHaveAttribute("aria-checked", "false");

    await expect
      .poll(() =>
        sendRuntimeMessage<{
          unlocked: boolean;
          sessionExpiresAt?: number;
        }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({
        unlocked: true,
        sessionExpiresAt: Number.MAX_SAFE_INTEGER
      });
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("pays the account behind a name and warns about a name nobody has", async () => {
  const account = "c".repeat(64);
  const rpc = await startMockRpcServer({
    balances: { currency: "100" }, chiRate: 25, chiEstimate: 500,
    names: { alice: { account, avatar: "https://avatar.example/alice.png" } }
  });
  const { context, extensionId, userDataDir } = await launchExtension();
  const webPictures: string[] = [];
  await context.route("https://avatar.example/**", (route) => {
    webPictures.push(route.request().url());
    return route.abort();
  });

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Mock local node",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    await popup.reload();
    await popup.locator("[data-go-send]").click();
    await popup.locator("#simple-amount").fill("1");
    const review = popup.getByRole("button", { name: "Review", exact: true });

    await popup.locator("#simple-to").fill("nobody");
    await review.click();
    await expect(popup.getByRole("dialog")).toContainText("Nobody on this network has this name.");
    await popup.getByRole("button", { name: "Cancel" }).click();

    await popup.locator("#simple-to").fill("Alice");
    await review.click();
    await expect(popup.locator(".statement")).toContainText("to alice");
    await expect(popup.locator(".statement .address")).toHaveText(account);
    await popup.getByRole("button", { name: "Edit" }).click();
    await expect(popup.locator("#simple-to")).toHaveValue("Alice");
    await review.click();
    await popup.getByRole("button", { name: "Send Transaction" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("Transaction sent.");
    expect(rpc.broadcastTransactions[0]?.payload.kwargs).toMatchObject({ to: account });
    expect(webPictures).toEqual([]);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("registers a name, waits for its start and makes it the account's name", async () => {
  const names = { bob: { account: "c".repeat(64) } };
  const rpc = await startMockRpcServer({ balances: { currency: "100" }, chiRate: 25, chiEstimate: 500, names });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Mock local node",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    await popup.reload();
    await openSettings(popup, "Names");
    await expect(popup.getByText("This node keeps no index")).toBeVisible();
    const lookUp = async (name: string) => {
      await popup.locator("#name-text").fill(name);
      await popup.getByRole("button", { name: "Look up" }).click();
    };

    await lookUp("bob");
    await expect(popup.locator(".flash-toast")).toContainText("belongs to somebody else");
    await lookUp("Alice");
    await expect(popup.getByText("This name is free")).toBeVisible();
    await popup.getByRole("button", { name: "Approve 5 XIAN" }).click();
    await popup.getByRole("button", { name: "Register name" }).click();

    const choose = popup.getByRole("button", { name: "Use as my name" });
    await expect(choose).toBeDisabled();
    await expect(choose).toBeEnabled();
    await expect(popup.getByText(/Yours until .*2027/)).toBeVisible();
    await expectNoHorizontalOverflow(popup);

    // The node cannot list the names, so the wallet remembers its own.
    await popup.reload();
    await openSettings(popup, "Names");
    await popup.locator('[data-name-open="alice"]').click();
    await choose.click();
    await popup.getByRole("button", { name: "Use this name" }).click();
    await expect(popup.getByText("Primary name")).toBeVisible();
    expect(rpc.broadcastTransactions.map(({ payload }) => [payload.contract, payload.function, payload.kwargs])).toEqual([
      ["currency", "approve", { amount: { __fixed__: "5" }, to: "con_nameservice" }],
      ["con_nameservice", "mint_name", { name: "alice" }],
      ["con_nameservice", "set_primary_name", { name: "alice" }]
    ]);
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await expect(popup.locator('[data-settings-page="names"]')).toContainText("alice");

    await popup.getByRole("button", { name: "Home" }).click();
    await popup.getByRole("button", { name: "Receive", exact: true }).click();
    await popup.getByRole("button", { name: /^alice/ }).click();
    await expect(popup.getByRole("heading", { name: "Names" })).toBeVisible();
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await expect(popup.getByRole("heading", { name: "Your Xian address" })).toBeVisible();
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("buys a name forever, with nothing to wait for", async () => {
  const rpc = await startMockRpcServer({ balances: { currency: "100" }, chiRate: 25, chiEstimate: 500, names: {} });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Mock local node",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    await popup.reload();
    await openSettings(popup, "Names");
    await popup.locator("#name-text").fill("alice");
    await popup.getByRole("button", { name: "Look up" }).click();
    await expect(popup.getByRole("button", { name: "Approve 5 XIAN" })).toBeVisible();
    const forever = popup.getByRole("button", { name: /^Forever/ });
    await forever.click();
    await expect(forever).toHaveAttribute("aria-pressed", "true");
    await expect(popup.getByText("Yours until")).toHaveCount(0);
    await expectNoHorizontalOverflow(popup);
    await popup.getByRole("button", { name: "Approve 60 XIAN" }).click();
    await popup.getByRole("button", { name: "Register name" }).click();

    await expect(popup.getByText("Yours forever")).toBeVisible();
    await expect(popup.getByRole("button", { name: "Use as my name" })).toBeEnabled();
    await expect(popup.getByText(/Renew/)).toHaveCount(0);
    expect(rpc.broadcastTransactions.map(({ payload }) => [payload.function, payload.kwargs])).toEqual([
      ["approve", { amount: { __fixed__: "60" }, to: "con_nameservice" }],
      ["mint_name", { name: "alice", forever: true }]
    ]);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("keeps what is typed while wallet data refreshes", async () => {
  const rpc = await startMockRpcServer({ balances: { currency: "100" } });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings", networkName: "Mock local node",
      expectedChainId: rpc.chainId, rpcUrl: rpc.url, dashboardUrl: rpc.url
    });
    await popup.reload();

    const refreshed = popup.getByText("Data refreshed.");
    const recipient = popup.locator("#simple-to");
    await popup.locator("[data-go-send]").click();
    await recipient.fill("b0b0");
    await popup.locator("[data-refresh]").click();
    await expect(refreshed).toBeVisible();
    await expect(recipient).toHaveValue("b0b0");
    await expect(popup.getByText("Available: 100 XIAN")).toBeVisible();

    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await openSettings(popup, "Contacts");
    await popup.locator("#contact-name").fill("Alice");
    await popup.locator("[data-refresh]").click();
    await expect(refreshed).toBeVisible();
    await expect(popup.locator("#contact-name")).toHaveValue("Alice");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("a click works while wallet data refreshes", async () => {
  const balances = { currency: "100" };
  const rpc = await startMockRpcServer({ balances });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery", rpc);
    await expect(popup.locator(".hero-balance")).toContainText("100");

    await popup.getByRole("button", { name: "Receive", exact: true }).hover();
    await popup.mouse.down();
    await popup.locator("[data-refresh]").evaluate((button: HTMLElement) => button.click());
    await expect(popup.getByText("Data refreshed.")).toBeVisible();
    await popup.mouse.up();
    await expect(popup.getByRole("heading", { name: "Your Xian address" })).toBeVisible();

    // What came in meanwhile is shown after the click.
    balances.currency = "250";
    await popup.getByRole("button", { name: "Back", exact: true }).click();
    await popup.locator("[data-refresh]").hover();
    await popup.mouse.down();
    await popup.locator("[data-refresh]").evaluate((button: HTMLElement) => button.click());
    await popup.waitForTimeout(500);
    await expect(popup.locator(".hero-balance")).toContainText("100");
    await popup.mouse.move(5, 300);
    await popup.mouse.up();
    await expect(popup.locator(".hero-balance")).toContainText("250");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("reminds of an unsaved recovery phrase until it is saved", async () => {
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await popup.getByRole("button", { name: "Create wallet" }).click();
    await popup.locator("#setup-password").fill("correct horse battery");
    await popup.locator("#setup-confirm").fill("another password");
    await popup.getByRole("button", { name: "Create wallet" }).click();
    await expect(popup.locator(".flash-toast")).toContainText("The passwords do not match.");
    await popup.locator("#setup-confirm").fill("correct horse battery");
    await popup.getByRole("button", { name: "Create wallet" }).click();
    await popup.getByRole("button", { name: "Later" }).click();
    // Closing the popup, to copy the address of a node, doesn't lose the step.
    await popup.reload();
    await connect(popup);

    const reminder = popup.getByRole("button", { name: "Save your recovery phrase" });
    await expect(reminder).toBeVisible();
    await popup.reload();
    await reminder.click();
    await popup.locator("#export-password").fill("correct horse battery");
    await popup.getByRole("button", { name: "Show recovery phrase" }).click();
    await expect(popup.locator(".recovery-phrase li")).toHaveCount(12);
    await popup.getByRole("button", { name: "I saved it" }).click();
    await expect(popup.locator("[data-go-send]")).toBeVisible();
    await expect(reminder).toHaveCount(0);
  } finally {
    await cleanupExtension(context, userDataDir);
  }
});

test("keeps an inline approval scrolled while wallet data refreshes", async () => {
  const rpc = await startMockRpcServer({
    chainId: "xian-local",
    chiRate: 25,
    chiEstimate: 500,
    nextNonce: 21
  });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await popup.setViewportSize({ width: 420, height: 600 });
    await createWalletInPopup(popup, "inline approval password");

    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Mock local node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url
    });
    await sendRuntimeMessage(popup, {
      type: "wallet_set_shell_mode",
      shellMode: "sidePanel"
    });

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);

    await startInjectedProviderRequest(dappPage, "inline-connect", {
      method: "xian_requestAccounts"
    });
    await expect(popup.getByText("Connect wallet")).toBeVisible();
    await popup.getByRole("button", { name: "Connect" }).click();
    await expect(await waitForInjectedProviderResult(dappPage, "inline-connect"))
      .toMatchObject({ status: "fulfilled" });

    await startInjectedProviderRequest(dappPage, "inline-send-call", {
      method: "xian_sendCall",
      params: [
        {
          intent: {
            contract: "currency",
            function: "transfer",
            kwargs: {
              to: "bob",
              amount: "5"
            }
          }
        }
      ]
    });

    const inlineApproval = popup.locator("[data-approval-id]");
    await expect(inlineApproval.getByText("Send contract call")).toBeVisible();
    await inlineApproval.locator("details.disclosure > summary").click();
    const exactTrust = inlineApproval.locator('[data-trust="exact"]');
    await inlineApproval.locator('[data-trust-option="exact"]').click();
    await expect(exactTrust).toBeChecked();

    const walletContent = popup.locator(".wallet-content");
    const scrollTop = await walletContent.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);
    await expect
      .poll(() => walletContent.evaluate((element) => element.scrollTop))
      .toBe(scrollTop);

    await popup.locator("[data-refresh]").click();
    await expect(popup.getByText("Data refreshed.")).toBeVisible();
    await expect
      .poll(() => walletContent.evaluate((element) => element.scrollTop))
      .toBe(scrollTop);
    await expect(inlineApproval.locator("details.disclosure")).toHaveJSProperty(
      "open",
      true
    );
    await expect(inlineApproval.locator('[data-trust="exact"]')).toBeChecked();

    await inlineApproval.getByRole("button", { name: "Approve call" }).click();
    await expect(await waitForInjectedProviderResult(dappPage, "inline-send-call"))
      .toMatchObject({ status: "fulfilled" });
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await rpc.close();
  }
});

test("filters advanced methods by export decorator and formats structured review arguments", async () => {
  const rpc = await startMockRpcServer({
    contractMethods: {
      currency: [
        {
          name: "transfer",
          arguments: [
            { name: "amount", type: "decimal" },
            { name: "to", type: "str" },
            { name: "tags", type: "list[str]" }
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
      ]
    },
    contractSources: {
      currency: `
@export
def transfer(amount: decimal, to: str, tags: list[str]):
    pass

@export(typecheck=False)
def balance_of(address: str):
    return 0

def private_helper():
    return "hidden"
`
    }
  });
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Mock local node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url
    });

    await popup.getByRole("button", { name: "Home" }).click();
    await popup.locator("[data-go-send]").click();
    await popup.locator("[data-switch-advanced]").click();
    await popup.locator("#send-contract").fill("currency");
    await popup.locator("[data-review-tx]").click();

    const functionSelect = popup.locator("#send-function");
    await expect(functionSelect).toContainText("transfer");
    await expect(functionSelect).toContainText("balance_of");
    await expect(functionSelect).not.toContainText("private_helper");

    await functionSelect.selectOption("transfer");
    const exact = "9007199254740993.000000000000000000000000000001";
    await popup.locator(".arg-value").nth(0).fill(exact);
    await popup.locator(".arg-value").nth(1).fill("bob");
    await expect(popup.getByLabel("Type of tags")).toHaveValue("list");
    await popup.locator(".arg-value").nth(2).fill('["abc", "def"]');
    await popup.locator("[data-chi-mode='manual']").check();
    // A number field accepts exponents. The review used to show 50,000 but sign 5.
    await popup.locator("#send-chi").fill("5e4");
    await popup.locator("[data-review-tx]").click();
    await expect(popup.locator(".flash-toast")).toContainText("whole number");
    await expect(popup.locator("[data-send-tx]")).toHaveCount(0);
    await popup.locator("#send-chi").fill("50000");
    await popup.locator("[data-review-tx]").click();

    await expect(popup.getByText("Transaction summary")).toBeVisible();
    const summary = popup.locator(".s-card", { hasText: "Transaction summary" });
    await expect(summary.locator(".s-row-key")).toHaveText([
      "Contract",
      "Function",
      "amount",
      "to",
      "tags"
    ]);
    await expect(summary.locator(".s-section-label")).toHaveText("Arguments");
    await expect(
      summary.locator(".s-row").filter({ hasText: "amount" }).getByText(exact)
    ).toBeVisible();
    await expect(
      summary.locator(".s-row").filter({ hasText: "to" }).getByText("bob")
    ).toBeVisible();
    const fee = popup.locator(".s-card", { hasText: "Transaction fee" });
    await expect(fee.locator(".s-row-key")).toHaveText(["Chi"]);
    await expect(fee.getByText("50,000")).toBeVisible();
    await expect(popup.getByText("[object Object]")).toHaveCount(0);
    await popup.locator("[data-send-tx]").click();
    await expect.poll(() => rpc.broadcastTransactions.length).toBe(1);
    expect(rpc.broadcastTransactions[0]?.payload.chi_supplied).toBe(50000);
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});

test("rejects or dismisses pending approvals and returns provider errors to the page", async () => {
  const dapp = await startDappServer(), node = await startMockRpcServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery", node);

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);

    const connectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "connect", {
      method: "xian_requestAccounts"
    });
    const connectApproval = await waitForApprovalPage(context, connectExistingPages);
    const connectClose = connectApproval.waitForEvent("close");
    await connectApproval.getByRole("button", { name: "Connect" }).click();
    await connectClose;
    expect(await waitForInjectedProviderResult(dappPage, "connect")).toEqual({
      status: "fulfilled",
      result: [expect.any(String)]
    });

    const rejectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "reject-sign", {
      method: "xian_signMessage",
      params: [{ message: "reject this" }]
    });
    const rejectApproval = await waitForApprovalPage(context, rejectExistingPages);
    await expect(
      rejectApproval.getByRole("heading", { name: "Sign message" })
    ).toBeVisible();
    const rejectClose = rejectApproval.waitForEvent("close");
    await rejectApproval.getByRole("button", { name: "Reject" }).click();
    await rejectClose;

    expect(await waitForInjectedProviderResult(dappPage, "reject-sign")).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "user rejected the request",
        name: "ProviderUnauthorizedError"
      })
    });

    const dismissExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "dismiss-sign", {
      method: "xian_signMessage",
      params: [{ message: "dismiss this" }]
    });
    const dismissApproval = await waitForApprovalPage(context, dismissExistingPages);
    await dismissApproval.close();

    expect(await waitForInjectedProviderResult(dappPage, "dismiss-sign")).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "approval dismissed",
        name: "ProviderUnauthorizedError"
      })
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await node.close();
  }
});

test("requires connected-origin approval before switching the wallet chain", async () => {
  const localRpc = await startMockRpcServer({ chainId: "xian-local" });
  const testRpc = await startMockRpcServer({ chainId: "xian-test" });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Local mock",
      expectedChainId: localRpc.chainId,
      rpcUrl: localRpc.url,
      dashboardUrl: localRpc.url
    });
    await sendRuntimeMessage(popup, {
      type: "wallet_save_network_preset",
      id: "testnet-preset",
      name: "Test mock",
      chainId: testRpc.chainId,
      rpcUrl: testRpc.url,
      dashboardUrl: testRpc.url,
      makeActive: false
    });
    const sourceNetwork = await sendRuntimeMessage<{
      activeNetworkId?: string;
    }>(popup, { type: "wallet_get_popup_state" });

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);
    await installProviderEventLog(dappPage);

    await startInjectedProviderRequest(dappPage, "unconnected-switch", {
      method: "xian_switchChain",
      params: [{ chainId: testRpc.chainId }]
    });
    expect(
      await waitForInjectedProviderResult(dappPage, "unconnected-switch")
    ).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "site is not connected to this wallet"
      })
    });
    expect(
      context.pages().filter((page) => page.url().includes("approval.html"))
    ).toHaveLength(0);

    const connectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "connect", {
      method: "xian_requestAccounts"
    });
    const connectApproval = await waitForApprovalPage(
      context,
      connectExistingPages
    );
    const connectClose = connectApproval.waitForEvent("close");
    await connectApproval.getByRole("button", { name: "Connect" }).click();
    await connectClose;
    expect(await waitForInjectedProviderResult(dappPage, "connect")).toEqual({
      status: "fulfilled",
      result: [expect.any(String)]
    });

    const rejectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "reject-switch", {
      method: "xian_switchChain",
      params: [{ chainId: testRpc.chainId }]
    });
    const rejectApproval = await waitForApprovalPage(
      context,
      rejectExistingPages
    );
    await expect(
      rejectApproval.getByRole("heading", { name: "Switch network" })
    ).toBeVisible();
    await expect(rejectApproval.getByText("Current network")).toBeVisible();
    await expect(rejectApproval.getByText("Requested network")).toBeVisible();
    const rejectClose = rejectApproval.waitForEvent("close");
    await rejectApproval.getByRole("button", { name: "Reject" }).click();
    await rejectClose;
    expect(
      await waitForInjectedProviderResult(dappPage, "reject-switch")
    ).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message: "user rejected the request"
      })
    });
    await expect
      .poll(() =>
        sendRuntimeMessage<{ activeNetworkId?: string }>(popup, {
          type: "wallet_get_popup_state"
        })
      )
      .toMatchObject({ activeNetworkId: sourceNetwork.activeNetworkId });
    expect(await readProviderEventLog(dappPage)).not.toContainEqual({
      event: "chainChanged",
      args: [testRpc.chainId]
    });

    const approveExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "approve-switch", {
      method: "xian_switchChain",
      params: [{ chainId: testRpc.chainId }]
    });
    const approveApproval = await waitForApprovalPage(
      context,
      approveExistingPages
    );
    const approveClose = approveApproval.waitForEvent("close");
    await approveApproval
      .getByRole("button", { name: "Switch network" })
      .click();
    await approveClose;
    expect(
      await waitForInjectedProviderResult(dappPage, "approve-switch")
    ).toEqual({
      status: "fulfilled",
      result: null
    });
    await expectLatestChainChange(dappPage, testRpc.chainId);
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await testRpc.close();
    await localRpc.close();
  }
});

test("rejects reviewed approvals after the active account or network changes", async () => {
  const localRpc = await startMockRpcServer({ chainId: "xian-local" });
  const testRpc = await startMockRpcServer({ chainId: "xian-test" });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Local mock",
      expectedChainId: localRpc.chainId,
      rpcUrl: localRpc.url,
      dashboardUrl: localRpc.url
    });
    await sendRuntimeMessage(popup, {
      type: "wallet_save_network_preset",
      id: "testnet-preset",
      name: "Test mock",
      chainId: testRpc.chainId,
      rpcUrl: testRpc.url,
      dashboardUrl: testRpc.url,
      makeActive: false
    });

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);
    const connectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "connect", {
      method: "xian_requestAccounts"
    });
    const connectApproval = await waitForApprovalPage(
      context,
      connectExistingPages
    );
    const connectClose = connectApproval.waitForEvent("close");
    await connectApproval.getByRole("button", { name: "Connect" }).click();
    await connectClose;
    expect(await waitForInjectedProviderResult(dappPage, "connect")).toEqual({
      status: "fulfilled",
      result: [expect.any(String)]
    });

    const networkExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "stale-network", {
      method: "xian_signMessage",
      params: [{ message: "reviewed on local" }]
    });
    const networkApproval = await waitForApprovalPage(
      context,
      networkExistingPages
    );
    await sendRuntimeMessage(popup, {
      type: "wallet_switch_network",
      presetId: "testnet-preset"
    });
    const networkClose = networkApproval.waitForEvent("close");
    await networkApproval
      .getByRole("button", { name: "Sign message" })
      .click();
    await networkClose;
    expect(
      await waitForInjectedProviderResult(dappPage, "stale-network")
    ).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message:
          "wallet account or network changed after this request was reviewed"
      })
    });

    const accountExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "stale-account", {
      method: "xian_signMessage",
      params: [{ message: "reviewed by account one" }]
    });
    const accountApproval = await waitForApprovalPage(
      context,
      accountExistingPages
    );
    await sendRuntimeMessage(popup, { type: "wallet_add_account" });
    const accountClose = accountApproval.waitForEvent("close");
    await accountApproval
      .getByRole("button", { name: "Sign message" })
      .click();
    await accountClose;
    expect(
      await waitForInjectedProviderResult(dappPage, "stale-account")
    ).toEqual({
      status: "rejected",
      error: expect.objectContaining({
        code: 4100,
        message:
          "wallet account or network changed after this request was reviewed"
      })
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await testRpc.close();
    await localRpc.close();
  }
});

test("pushes chainChanged events to connected pages when the active network preset changes", async () => {
  const localRpc = await startMockRpcServer({ chainId: "xian-local" });
  const testRpc = await startMockRpcServer({ chainId: "xian-test" });
  const dapp = await startDappServer();
  const { context, extensionId, userDataDir } = await launchExtension();

  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");

    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Local mock",
      expectedChainId: localRpc.chainId,
      rpcUrl: localRpc.url,
      dashboardUrl: localRpc.url
    });

    const dappPage = await context.newPage();
    await dappPage.goto(dapp.url);
    await waitForInjectedProvider(dappPage);
    await installProviderEventLog(dappPage);

    const connectExistingPages = new Set(context.pages());
    await startInjectedProviderRequest(dappPage, "connect", {
      method: "xian_requestAccounts"
    });
    const connectApproval = await waitForApprovalPage(context, connectExistingPages);
    const connectClose = connectApproval.waitForEvent("close");
    await connectApproval.getByRole("button", { name: "Connect" }).click();
    await connectClose;
    expect(await waitForInjectedProviderResult(dappPage, "connect")).toEqual({
      status: "fulfilled",
      result: [expect.any(String)]
    });

    await sendRuntimeMessage(popup, {
      type: "wallet_save_network_preset",
      id: "testnet-preset",
      name: "Test mock",
      chainId: testRpc.chainId,
      rpcUrl: testRpc.url,
      dashboardUrl: testRpc.url,
      makeActive: false
    });
    await sendRuntimeMessage(popup, {
      type: "wallet_switch_network",
      presetId: "testnet-preset"
    });

    await expectLatestChainChange(dappPage, testRpc.chainId);

    await startInjectedProviderRequest(dappPage, "chain-id", {
      method: "xian_chainId"
    });
    expect(await waitForInjectedProviderResult(dappPage, "chain-id")).toEqual({
      status: "fulfilled",
      result: testRpc.chainId
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await dapp.close();
    await testRpc.close();
    await localRpc.close();
  }
});
