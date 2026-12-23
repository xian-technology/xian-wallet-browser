import { describe, expect, it } from "vitest";

import { renderApps, type AppsModel } from "./apps-view";

const origin = "https://swap.example";
const model = {
  connectedOrigins: [origin, "https://nft.example"],
  connectedDappMetadata: { [origin]: { name: "<b>Swap</b>" } },
  trustedDappPolicies: [
    {
      id: "p1",
      origin,
      label: "Transfers",
      methods: ["xian_sendCall"],
      contract: "currency",
      function: "transfer",
      argumentScope: "any",
      chainId: "xian-local-1",
      expiresAt: null
    }
  ]
} as unknown as AppsModel;

describe("renderApps", () => {
  it("names each app by itself and by its site, escaped", () => {
    const html = renderApps(model);
    expect(html).toContain("swap.example");
    expect(html).not.toContain("<b>Swap</b>");
    expect(html).toContain('data-disconnect-origin="https://nft.example"');
  });

  it("spells out what an app may do without asking, next to the way to end it", () => {
    const html = renderApps(model);
    expect(html).toContain("currency.transfer");
    expect(html).toContain("Any arguments");
    expect(html).toContain("No expiry");
    expect(html).toContain('data-remove-trusted-policy="p1"');
  });

  it("offers to disconnect all only when there are several", () => {
    expect(renderApps(model)).toContain("data-disconnect-all");
    expect(renderApps({ ...model, connectedOrigins: [origin] })).not.toContain("data-disconnect-all");
  });

  it("explains itself when nothing is connected", () => {
    expect(renderApps({ ...model, connectedOrigins: [] })).toContain("No connected apps");
  });
});
