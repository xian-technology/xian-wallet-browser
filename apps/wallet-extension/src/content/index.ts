import type { WalletConnectedDappMetadata } from "@xian-tech/wallet-core";

import {
  PAGE_BRIDGE_SOURCE,
  fail,
  isPageBridgeMessage,
  sendRuntimeMessage,
  type PageProviderEventMessage,
  type PageProviderResponseMessage
} from "../shared/messages";
import { askWallet } from "./provider-request";

function injectProviderScript(): void {
  if (document.documentElement.dataset.xianWalletShellInjected === "true") {
    return;
  }

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("inpage.js");
  script.type = "module";
  script.onload = () => {
    script.remove();
  };
  (document.head || document.documentElement).appendChild(script);
  document.documentElement.dataset.xianWalletShellInjected = "true";
}

function postToPage(
  message: PageProviderResponseMessage | PageProviderEventMessage
): void {
  window.postMessage(message, window.location.origin);
}

function sleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, durationMs);
  });
}

function metadataText(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}

function absoluteHttpUrl(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 2048) {
    return undefined;
  }
  try {
    const url = new URL(trimmed, document.baseURI || window.location.href);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function largestIconSize(sizes: string | null): number {
  if (!sizes) {
    return 0;
  }
  if (sizes.toLowerCase().split(/\s+/).includes("any")) {
    return 10_000;
  }
  return sizes
    .split(/\s+/)
    .map((entry) => {
      const match = /^(\d+)x(\d+)$/i.exec(entry);
      return match ? Math.max(Number(match[1]), Number(match[2])) : 0;
    })
    .reduce((largest, size) => Math.max(largest, size), 0);
}

function faviconScore(link: HTMLLinkElement): number {
  const rel = link.rel.toLowerCase();
  const href = link.getAttribute("href") ?? "";
  const isSvg = /\.svg(?:[?#]|$)/i.test(href);
  const size = largestIconSize(link.getAttribute("sizes"));
  return (
    size +
    (isSvg ? 20_000 : 0) +
    (rel.includes("apple-touch-icon") ? 5_000 : 0) +
    (rel.includes("shortcut") ? 500 : 0) +
    (rel.includes("icon") ? 1_000 : 0)
  );
}

function collectPageMetadata(): WalletConnectedDappMetadata {
  const siteName = metadataText(
    document
      .querySelector<HTMLMetaElement>(
        'meta[property="og:site_name"], meta[name="application-name"]'
      )
      ?.content
  );
  const title = metadataText(document.title);
  const iconUrl =
    Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel*="icon"]'))
      .map((link) => ({
        href: absoluteHttpUrl(link.href || link.getAttribute("href")),
        score: faviconScore(link)
      }))
      .filter((candidate): candidate is { href: string; score: number } =>
        Boolean(candidate.href)
      )
      .sort((left, right) => right.score - left.score)[0]?.href ??
    absoluteHttpUrl("/favicon.ico");

  return {
    name: siteName ?? title,
    iconUrl
  };
}

injectProviderScript();

window.addEventListener("message", async (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (event.source !== window || !isPageBridgeMessage(data)) {
    return;
  }
  if (data.direction !== "request") {
    return;
  }

  try {
    const result = await askWallet(
      {
        type: "provider_request",
        origin: window.location.origin,
        requestId: data.id,
        request: data.request,
        dappMetadata: collectPageMetadata()
      },
      sendRuntimeMessage,
      sleep
    );

    postToPage({
      source: PAGE_BRIDGE_SOURCE,
      direction: "response",
      id: data.id,
      success: true,
      result
    });
  } catch (error) {
    postToPage({
      source: PAGE_BRIDGE_SOURCE,
      direction: "response",
      id: data.id,
      success: false,
      error: fail(error).error
    });
  }
});

chrome.runtime.onMessage.addListener((message: {
  type?: string;
  event?: string;
  args?: unknown[];
  targetOrigin?: string;
}) => {
  if (message.type !== "provider_event") {
    return;
  }
  if (message.targetOrigin && message.targetOrigin !== window.location.origin) {
    return;
  }
  postToPage({
    source: PAGE_BRIDGE_SOURCE,
    direction: "event",
    event: message.event ?? "unknown",
    args: message.args ?? []
  });
});
