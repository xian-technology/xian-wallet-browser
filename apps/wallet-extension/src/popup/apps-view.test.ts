import { describe, expect, it } from "vitest";
import type { AppAddresses } from "@xian-tech/client";

import { formatTimestamp } from "../shared/format";
import { renderAppFavicon } from "./app-favicon";
import { assetColor } from "./assets";
import { renderAppSheet, renderApps, type AppsModel } from "./apps-view";

const origin = "https://swap.example";
const lab = "https://lab.example";
const addresses: AppAddresses = { "test-chain": { snakx: origin, dao: "https://dao.example", hub: "https://hub.example" } };
const rule = {
  id: "p1", origin, methods: ["xian_sendCall"], contract: "currency", function: "transfer", argumentScope: "any", chainId: "test-chain"
};
const model = (change: object = {}) => ({
  connectedOrigins: [], connectedDappMetadata: {}, trustedDappPolicies: [], accounts: [], knownChainId: "test-chain", ...change
}) as unknown as AppsModel;
const page = (change: object = {}, showAll = false) => renderApps(model(change), { showAll, addresses });

const found = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((match) => match[1]!);
const titles = (html: string) => found(html, /class="row-title">([^<]*)</g);
/** The groups of a page: the title, and the names of the rows. */
const groups = (html: string) =>
  html.split('<section class="group">').slice(1).map((group) => [found(group, /class="group-title">([^<]*)</g)[0], titles(group)]);

describe("the Apps page", () => {
  it("offers the apps of the network, each with what it is for", () => {
    const html = page();
    expect(groups(html)).toEqual([["Xian apps", ["SnakX", "Xian DAO"]], ["For developers", ["Xian Hub"]]]);
    expect(found(html, /class="row-note">([^<]*)</g)).toEqual(["Trade tokens", "Manage shared funds by vote", "Find ready-made contracts"]);
    expect(found(html, / href="([^"]*)"/g)).toEqual([origin, "https://dao.example", "https://hub.example"]);
    expect(html).not.toContain("data-manage-app");
  });

  it("moves an app up when it is connected, the newest first", () => {
    const html = page({ connectedOrigins: [origin, lab], connectedDappMetadata: { [origin]: { name: "Swap" } } });
    expect(groups(html)).toEqual([["Connected", ["lab.example", "SnakX"]], ["Xian apps", ["Xian DAO"]], ["For developers", ["Xian Hub"]]]);
    expect(found(html, / data-manage-app="([^"]*)"/g)).toEqual([lab, origin]);
    expect(found(html, / href="([^"]*)"/g).slice(0, 2)).toEqual([lab, origin]);
  });

  it("shows what a site says about itself as text", () => {
    const html = page({ connectedOrigins: [lab], connectedDappMetadata: { [lab]: { name: "<b>Lab</b>" } } });
    expect(html).toContain("&lt;b&gt;Lab");
    expect(html).not.toContain("<b>");
  });

  it("says where a site is unless that is its name, and shows its own picture", () => {
    const html = page({
      knownChainId: "other", connectedOrigins: [lab, "https://bare.example"],
      connectedDappMetadata: { [lab]: { name: "Lab", iconUrl: "https://lab.example/i.png" } }
    });
    expect(groups(html)).toEqual([["Connected", ["bare.example", "Lab"]]]);
    expect(found(html, /class="row-note">([^<]*)</g)).toEqual(["lab.example"]);
    expect(html).toContain(renderAppFavicon({ letter: "L", background: assetColor("lab.example"), iconUrl: "https://lab.example/i.png" }));
  });

  it("stays short with many connections, until all are asked for", () => {
    const connectedOrigins = ["a", "b", "c", "d"].map((name) => `https://${name}.example`);
    const shown = (html: string) => [(groups(html)[0]![1] as string[]).length, found(html, /data-toggle-all-apps[^>]*>([^<]*)</g)[0]];
    expect(shown(page({ connectedOrigins }))).toEqual([3, "Show all 4"]);
    expect(shown(page({ connectedOrigins }, true))).toEqual([4, "Show fewer"]);
    expect(shown(page({ connectedOrigins: connectedOrigins.slice(1) }))).toEqual([3, undefined]);
  });

  it("offers to disconnect all only when there are several", () => {
    expect(page({ connectedOrigins: [origin, lab] })).toContain("data-disconnect-all-prompt");
    expect(page({ connectedOrigins: [origin] })).not.toContain("data-disconnect-all-prompt");
  });

  it("says why it is empty", () => {
    expect(page({ knownChainId: "other" })).toContain("No apps on this network yet");
    expect(page({ knownChainId: undefined })).toContain("has to reach this network once");
    expect(page()).not.toContain('class="empty"');
  });
});

describe("the sheet of a connected app", () => {
  const sheet = (change: object, of = origin) => renderAppSheet(model(change), of, addresses);

  it("says what the app may do, opens it and ends the connection", () => {
    const html = sheet({ connectedOrigins: [origin] });
    expect(html).toMatch(/<h2 [^>]*>SnakX<\/h2>/);
    expect(html).toContain("swap.example");
    expect(titles(html)).toEqual(["See your address", "Ask you to sign"]);
    expect(html).toContain("You approve every request.");
    expect(html).toMatch(/<a class="button" href="https:\/\/swap\.example"[^>]*>Open<\/a>/);
    expect(html).toContain(`data-disconnect-origin="${origin}" data-app-name="SnakX"`);
  });

  it("lists what it runs without asking, next to the way to end it", () => {
    const html = sheet({ connectedOrigins: [origin], trustedDappPolicies: [{ ...rule, expiresAt: 5 }, { ...rule, id: "p2", origin: lab }] });
    expect(html).toContain("You approve every request, except these:");
    expect(titles(html)[2]).toBe("Runs currency.transfer without asking");
    expect(html).toContain(`Any arguments · On test-chain · Until ${formatTimestamp(5)}`);
    expect(found(html, /data-remove-trusted-policy="([^"]*)"/g)).toEqual(["p1"]);
  });

  it("says for which account a rule holds when there are several", () => {
    const accounts = [{ index: 0, name: "Savings", publicKey: "a1" }, { index: 1, name: "Daily", publicKey: "a2" }];
    expect(sheet({ connectedOrigins: [origin], accounts, trustedDappPolicies: [{ ...rule, account: "a2", maxChi: 252 }] })).toContain("Up to 252 chi · With Daily");
  });

  it("is gone with the connection", () => {
    expect(sheet({})).toBe("");
  });
});
