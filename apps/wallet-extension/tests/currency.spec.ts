import { expect, test } from "@playwright/test";

import { cleanupExtension, createWalletInPopup, launchExtension, openExtensionPage, openSettings, startMockRpcServer } from "./helpers";

test("shows the balance in the user's currency, once they want that", async ({}, testInfo) => {
  const values: Record<string, ["int" | "decimal", string]> = {
    "con_pairs.toks_to_pair:con_usd:currency": ["int", "7"],
    "con_pairs.pairs:7:reserve0": ["decimal", "500"],
    "con_pairs.pairs:7:reserve1": ["decimal", "2000"]
  };
  const node = await startMockRpcServer({ balances: { currency: "1234.5" }, values });
  const { context, extensionId, userDataDir } = await launchExtension();
  try {
    const popup = await openExtensionPage(context, extensionId, "popup.html");
    await createWalletInPopup(popup, "isolated wallet test", node);
    // No test asks a service on the internet.
    const worker = context.serviceWorkers()[0]!;
    await worker.evaluate(() => {
      const asked: string[] = [];
      Object.assign(globalThis, { asked });
      const fetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (input, init) => {
        if (!String(input).includes("frankfurter")) return fetch(input, init);
        asked.push(String(input));
        return Promise.resolve(new Response(JSON.stringify({ rates: { EUR: 0.5 } })));
      };
    });
    const asked = () => worker.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);
    const balance = popup.locator(".hero-balance"), flash = popup.locator(".flash-toast");
    const home = async () => {
      await popup.locator("[data-settings-back]").click();
      await popup.getByRole("button", { name: "Home", exact: true }).click();
    };
    await expect(balance).toHaveText("1,234.5XIAN");

    await openSettings(popup, "Currency");
    await popup.getByRole("button", { name: /^Euro/ }).click();
    await expect(popup.getByRole("button", { name: /^Euro/ })).toHaveAttribute("aria-pressed", "true");
    await home();
    await expect(balance).toHaveText("1,234.5XIAN");
    await balance.click();
    await expect(flash).toContainText("To see EUR, set a dollar token for this network in Settings → Networks.");
    await expect(balance).toHaveText("1,234.5XIAN");

    await openSettings(popup, "Networks");
    await popup.getByRole("button", { name: "Edit Test network" }).click();
    await popup.locator("#network-dollar-token").fill("con_usd");
    await popup.locator("#network-form").screenshot({ path: testInfo.outputPath("network.png") });
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(flash).toContainText("Network saved.");
    await home();
    expect(node.requests.filter((request) => request.includes("con_pairs.pairs"))).toEqual([]);
    expect(await asked()).toEqual([]);

    await balance.click();
    await expect(balance).toHaveText("≈ 154.31EUR");
    await popup.screenshot({ path: testInfo.outputPath("home.png") });
    expect(await asked()).toEqual(["https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR"]);
    // The next popup starts with it, and with the price of that moment.
    values["con_pairs.pairs:7:reserve0"] = ["decimal", "1000"];
    await popup.reload();
    await expect(balance).toHaveText("≈ 308.63EUR");
    // Without a price, the balance itself is still there.
    delete values["con_pairs.toks_to_pair:con_usd:currency"];
    await popup.reload();
    await expect(balance).toHaveText("1,234.5XIAN");
    await balance.click();
    await expect(flash).toContainText("There is no price for XIAN on this network yet.");

    values["con_pairs.toks_to_pair:con_usd:currency"] = ["int", "7"];
    await balance.click();
    await expect(balance).toHaveText("≈ 308.63EUR");
    await balance.click();
    await expect(balance).toHaveText("1,234.5XIAN");
  } finally {
    await cleanupExtension(context, userDataDir);
    await node.close();
  }
});
