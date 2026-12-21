import { describe, expect, it } from "vitest";

import manifest from "../../public/manifest.json";
import { assetSubline, renderTokenIcon } from "./assets";

// Token names, symbols and logos are free text any issuer can set. A logo URL
// of a token the user never tracked must not be fetched (it would tell the
// issuer the user's IP next to their address), and the contract name is the
// only part a copycat token cannot imitate.
const remote = "https://issuer.example/logo.png?victim=abc";
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';

describe("renderTokenIcon", () => {
  it("never loads a remote logo for an untracked token", () => {
    const html = renderTokenIcon({ contract: "con_airdrop", symbol: "XIAN", icon: remote, tracked: false });

    expect(html).not.toContain("<img");
    expect(html).not.toContain("issuer.example");
    expect(html).toContain(">\n      X\n");
  });

  it("shows an untracked token's on-chain SVG inline", () => {
    const html = renderTokenIcon({ contract: "con_airdrop", symbol: "AIR", icon: svg, tracked: false });

    expect(html).toContain('src="data:image/svg+xml;charset=utf-8,');
  });

  it("loads a tracked token's https logo", () => {
    const html = renderTokenIcon({ contract: "con_mine", symbol: "MINE", icon: remote, tracked: true });

    expect(html).toContain(`src="${remote.replace("&", "&amp;")}"`);
  });

  it("loads a tracked token's data: image but no untracked one", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    expect(renderTokenIcon({ contract: "con_mine", symbol: "M", icon, tracked: true })).toContain(`src="${icon}"`);
    expect(renderTokenIcon({ contract: "con_mine", symbol: "M", icon, tracked: false })).not.toContain("<img");
  });

  it("loads no logo the extension CSP would refuse", () => {
    for (const icon of ["http://issuer.example/a.png", "javascript:alert(1)", "blob:x", "ftp://a/b"]) {
      expect(renderTokenIcon({ contract: "con_mine", symbol: "M", icon, tracked: true })).not.toContain("<img");
    }
  });
});

describe("assetSubline", () => {
  it("always names the contract", () => {
    expect(assetSubline({ contract: "con_fake", name: "Xian" })).toBe("Xian · con_fake");
    expect(assetSubline({ contract: "currency", name: "Xian" })).toBe("Xian · currency");
    expect(assetSubline({ contract: "con_x" })).toBe("con_x");
    expect(assetSubline({ contract: "con_x", name: " con_x " })).toBe("con_x");
  });
});

describe("extension CSP", () => {
  it("restricts images to bundled files, inline data and https", () => {
    const directives = manifest.content_security_policy.extension_pages.split(";").map((d) => d.trim());

    expect(directives).toContain("img-src 'self' data: https: http://localhost:* http://127.0.0.1:*");
  });
});
