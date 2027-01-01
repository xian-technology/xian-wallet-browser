import { expect, test, type Page } from "@playwright/test";
import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, sendRuntimeMessage, startMockRpcServer } from "./helpers";

const TO = "ab".repeat(32);

type HeldPage = { hold(): void; release(): void; releaseMethods(): void; releaseEstimate?(): void; xian: string };

/**
 * What the popup asks about the DEX and the account's history is answered only
 * after `release()`, at first and after every `hold()`; what a contract offers
 * after `releaseMethods()`. The DEX is made up here.
 */
async function answerLate(popup: Page): Promise<void> {
  await popup.addInitScript(() => {
    const page = window as never as HeldPage;
    let released: Promise<void>;
    const methods = new Promise<void>((resolve) => { page.releaseMethods = resolve; });
    page.hold = () => { released = new Promise((resolve) => { page.release = resolve; }); };
    page.hold();
    page.xian = "100";
    const token = (contract: string, balance: string) => ({
      contract, name: contract, symbol: contract, logoUrl: null, logoSvg: null,
      precision: null, balance, allowance: "1000000", feeOnTransfer: false
    });
    const runtime = (window as never as { chrome: { runtime: { sendMessage(message: { type?: string }, answer: (response: unknown) => void): void } } }).chrome.runtime;
    const send = runtime.sendMessage.bind(runtime), load = window.fetch.bind(window);
    let popupState: unknown;
    runtime.sendMessage = (message, answer) => {
      if (message.type === "wallet_get_popup_state") {
        if (page.releaseEstimate) return answer(popupState);
        return send(message, (result) => { popupState = result; answer(result); });
      }
      const feePolicy = { txFeeMode: "paid_metered", chiRate: "500", maxTxChi: 200_000 };
      if (message.type === "wallet_get_fee_policy") return answer({ ok: true, result: feePolicy });
      if (message.type === "wallet_estimate_transaction") {
        page.releaseEstimate = () => answer({ ok: true, result: { estimated: 300, supply: 302, estimatedFee: "0.6", feePolicy } });
        return;
      }
      if (message.type === "wallet_get_contract_methods") return void methods.then(() => send(message, answer));
      if (message.type !== "wallet_get_dex_snapshot") return send(message, answer);
      void released.then(() => answer({
        ok: true,
        result: {
          available: true, contract: "con_dex", pairsContract: "con_pairs", tradeFeeBps: 30, maxHops: 2,
          pairs: [{
            id: 1, token0: "con_test", token1: "currency", reserve0: "100000", reserve1: "100000",
            totalSupply: "100000", blockTimestampLast: null, creationTime: null
          }],
          tokens: [token("currency", page.xian), token("con_test", "7")]
        }
      }));
    };
    window.fetch = async (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes("txs_by_")) await released;
      return load(input, init);
    };
  });
}

const hold = (popup: Page) => popup.evaluate(() => (window as never as HeldPage).hold());

/** Lets the answers through and waits until the page was drawn again with them. */
async function releaseAndRedraw(popup: Page, field: string, answers: "release" | "releaseMethods" = "release"): Promise<void> {
  const before = await popup.locator(field).elementHandle();
  await popup.evaluate((name) => (window as never as HeldPage)[name](), answers);
  await expect.poll(() => before!.evaluate((element) => element.isConnected)).toBe(false);
}

test("keeps what is typed while the wallet still loads", async () => {
  const node = await startMockRpcServer({
    balances: { currency: "100" },
    contractMethods: { con_test: [{ name: "call", arguments: [{ name: "note", type: "str" }] }] },
    contractSources: { con_test: "@export\ndef call(note: str):\n    pass\n" }
  });
  const { context, extensionId, userDataDir } = await launchExtension();
  context.setDefaultTimeout(10_000);
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "correct horse battery");
    await sendRuntimeMessage(popup, { type: "wallet_update_settings", networkName: "Local", expectedChainId: node.chainId, rpcUrl: node.url, dashboardUrl: node.url });
    await answerLate(popup);
    await popup.reload();

    const typeTransfer = async (from: string) => {
      await test.step(`a transfer, coming from ${from}`, async () => {
        await popup.locator("[data-go-send]").click();
        await popup.locator("#simple-to").fill(TO);
        await popup.locator("#simple-amount").fill("0.1");
        await releaseAndRedraw(popup, "#simple-to");
        await expect(popup.locator("#simple-to")).toHaveValue(TO);
        await expect(popup.locator("#simple-amount")).toHaveValue("0.1");
        await popup.locator("[data-back-home]").click();
      });
    };
    await typeTransfer("home");
    await hold(popup);
    await popup.locator("[data-go-trade]").click();
    await popup.locator("[data-back-home]").click();
    await typeTransfer("a swap page still loading");
    await hold(popup);
    await popup.locator("[data-tab=activity]").click();
    await popup.locator("[data-tab=home]").click();
    await typeTransfer("a history still loading");

    await test.step("a contract call", async () => {
      await hold(popup);
      await popup.locator("[data-tab=activity]").click();
      await popup.locator("[data-tab=home]").click();
      await popup.locator("[data-go-send]").click();
      await popup.locator("[data-switch-advanced]").click();
      await popup.locator("#send-contract").fill("con_test");
      await popup.locator("[data-chi-mode=manual]").check();
      await popup.locator("#send-chi").fill("500");
      await releaseAndRedraw(popup, "#send-chi", "releaseMethods");
      await expect(popup.locator("#send-function")).toContainText("call");
      await expect(popup.locator("#send-chi")).toHaveValue("500");
      await popup.locator("#send-function").selectOption("call");
      await popup.locator(".arg-value").fill("typed early");
      await releaseAndRedraw(popup, ".arg-value");
      await expect(popup.locator(".arg-value")).toHaveValue("typed early");
      await popup.locator("[data-review-tx]").click();
      await popup.waitForFunction(() => !!(window as never as HeldPage).releaseEstimate);
      await popup.locator("#send-chi").fill("600");
      await popup.evaluate(() => (window as never as HeldPage).releaseEstimate!());
      await expect(popup.locator("#send-chi")).toHaveValue("600", { timeout: 3000 });
      await popup.evaluate(() => { delete (window as never as HeldPage).releaseEstimate; });
      await popup.locator("[data-review-tx]").click();
      await popup.waitForFunction(() => !!(window as never as HeldPage).releaseEstimate);
      await popup.locator("[data-switch-simple]").click();
      await popup.locator("#simple-amount").fill("3.4");
      await popup.evaluate(() => (window as never as HeldPage).releaseEstimate!());
      await expect(popup.locator("#simple-amount")).toHaveValue("3.4", { timeout: 3000 });
      await expect(popup.locator("[data-send-tx]")).toHaveCount(0);
      await popup.locator("[data-back-home]").click();
    });

    await test.step("a change to the transfer while its fee is being estimated", async () => {
      await popup.evaluate(() => { delete (window as never as HeldPage).releaseEstimate; });
      await popup.locator("[data-go-send]").click();
      await popup.locator("#simple-to").fill(TO);
      await popup.locator("#simple-amount").fill("0.1");
      await popup.locator("[data-review-simple]").click();
      await popup.waitForFunction(() => !!(window as never as HeldPage).releaseEstimate);
      await popup.locator("#simple-amount").fill("0.2");
      await popup.evaluate(() => (window as never as HeldPage).releaseEstimate!());
      await expect(popup.locator("#simple-amount")).toHaveValue("0.2", { timeout: 3000 });
      await expect(popup.locator("[data-review-simple]")).toBeEnabled({ timeout: 3000 });
      await popup.locator("[data-back-home]").click();
    });

    await test.step("a swap: a typed amount stays, Max follows the balance", async () => {
      const amount = popup.locator("#trade-amount");
      await popup.locator("[data-go-trade]").click();
      await popup.locator("[data-trade-max]").click();
      await expect(amount).toHaveValue("100");
      await hold(popup);
      await popup.locator("[data-refresh-trade]").click();
      await popup.evaluate(() => { (window as never as HeldPage).xian = "90"; });
      await releaseAndRedraw(popup, "#trade-amount");
      await expect(amount).toHaveValue("90");
      await hold(popup);
      await popup.locator("[data-refresh-trade]").click();
      await amount.fill("5");
      await releaseAndRedraw(popup, "#trade-amount");
      await expect(amount).toHaveValue("5");
    });
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
