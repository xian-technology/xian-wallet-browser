import { expect, test } from "@playwright/test";
import {
  cleanupExtension,
  createWalletInPopup,
  launchExtension,
  openExtensionPage,
  sendRuntimeMessage,
  startMockRpcServer,
} from "./helpers";

test("packaged private route requires a pinned pool, preserves its encrypted backup and reviews a real local deposit", async () => {
  test.setTimeout(210_000);
  const rpc = await startMockRpcServer();
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "test-password");
    await sendRuntimeMessage(popup, {
      type: "wallet_update_settings",
      networkName: "Validating node",
      expectedChainId: rpc.chainId,
      rpcUrl: rpc.url,
      dashboardUrl: rpc.url,
    });
    await popup.reload();
    await popup.getByRole("button", { name: "Home", exact: true }).click();
    const opened = context.waitForEvent("page");
    await popup
      .getByRole("link", { name: "Private XIAN", exact: true })
      .click();
    const page = await opened;
    await expect(page.locator("#status")).toContainText("disabled");
    await expect(page.locator("#create")).toBeDisabled();
    const pin = {
      version: 1,
      trust: "validating-node",
      chain_id: rpc.chainId,
      pool_id: "a".repeat(64),
      first_block_hash: "b".repeat(64),
      rpc_url: rpc.url,
    };
    await context.serviceWorkers()[0]!.evaluate(
      ({ pin }) => {
        const original = globalThis.fetch.bind(globalThis);
        globalThis.fetch = (async (input, init) => {
          if (
            new URL(input instanceof Request ? input.url : String(input))
              .origin !== new URL(pin.rpc_url).origin ||
            init?.method !== "POST"
          )
            return original(input, init);
          const req = JSON.parse(String(init.body)),
            path = req.params.path;
          let result;
          if (req.method === "block")
            result = {
              block_id: { hash: pin.first_block_hash },
              block: {
                header: {
                  height: req.params.height,
                  chain_id: pin.chain_id,
                  app_hash: "d".repeat(64),
                },
              },
            };
          else if (req.method === "abci_query" && path === "/matrict/status") {
            const state = {
              enabled: true,
              suite: "xian-matrict-n50-v1",
              chain_id: pin.chain_id,
              pool_id: pin.pool_id,
              height: 2,
              app_hash: "d".repeat(64),
              note_count: 0,
              serial_count: 0,
            };
            result = {
              response: {
                code: 0,
                height: "2",
                value: btoa(JSON.stringify(state)),
              },
            };
          } else throw Error("Unexpected remote request from private wallet");
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, result }),
            { status: 200 },
          );
        }) as typeof fetch;
      },
      { pin },
    );
    await page
      .locator("#pin")
      .fill(JSON.stringify({ ...pin, pool_id: "c".repeat(64) }));
    await page.locator("#configure").click();
    await expect(page.locator("#status")).toContainText("mismatch");
    await page.locator("#pin").fill(JSON.stringify(pin));
    await page.locator("#configure").click();
    await expect(page.locator("#status")).toContainText("enabled");
    const password = "private-test-password";
    await page.locator("#password").fill(password);
    await page.locator("#create").click();
    await expect(page.locator("#status")).toContainText("created", {
      timeout: 45_000,
    });
    await page.locator("#password").fill(password);
    await page.locator("#invoice").click();
    await expect(page.locator("#invoice-result")).toHaveValue(/^xmi1:/, {
      timeout: 45_000,
    });
    const { backup } = await sendRuntimeMessage<{ backup: string }>(page, {
      type: "wallet_private_payments",
      input: { action: "export" },
    });
    expect(JSON.parse(backup)).toMatchObject({
      format: "xian-matrict-wallet-v1",
    });
    expect(backup).not.toContain(password);
    await page.locator("#password").fill(password);
    await page.locator("#amount").fill("0.00000013");
    await page.locator("#chi").fill("2000");
    await page.locator("#prepare").click();
    await expect(page.locator("#review-text")).toContainText(
      "13 atomic XIAN units",
      { timeout: 45_000 },
    );
    await expect(page.locator("#review-text")).toContainText(
      "Maximum chi: 2000",
    );
    await page.locator("#cancel").click();
    await sendRuntimeMessage(popup, { type: "wallet_lock" });
    await expect(page.locator("#status")).toContainText("locked");
    await expect(page.locator("#invoice-result")).toHaveValue("");
  } finally {
    await cleanupExtension(context, userDataDir);
    await rpc.close();
  }
});
