import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import type { mockStaking } from "./mock-staking";
import { XianClient, executionFee, decodeSubmittedTransaction, type XianSignedTransaction } from "@xian-tech/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(__dirname, "../dist");

function json(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, {
    "content-type": "application/json"
  });
  response.end(JSON.stringify(body));
}

function html(response: ServerResponse, statusCode: number, body: string): void {
  response.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8"
  });
  response.end(body);
}

function base64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

export async function launchExtension(): Promise<{
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
}> {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "xian-wallet-extension-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    viewport: {
      width: 420,
      height: 780
    },
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`
    ]
  });

  let serviceWorker = context.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker");
  }

  // Chromium may report a dormant MV3 worker before its first extension event.
  // An empty profile has no wallet, so this local UI request needs no node.
  const startupPage = await context.newPage();
  await startupPage.goto(new URL("popup.html", serviceWorker.url()).href);
  await startupPage.evaluate(() => chrome.runtime.sendMessage({ type: "wallet_get_popup_state" }));

  // A developer may already have a real node at the product's default address.
  // Fixtures must use their own mock RPC even during wallet setup and screenshots.
  await serviceWorker.evaluate(() => {
    const isDefaultRpc = (value: string | URL): boolean => {
      const url = new URL(value, location.href);
      return url.port === "26657" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    };
    const fetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
      const url = typeof input === "string" || input instanceof URL ? input : input.url;
      if (isDefaultRpc(url)) {
        return Promise.reject(new TypeError("Browser fixtures require a dedicated mock RPC."));
      }
      return fetch(input, init);
    };
    const WebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        if (isDefaultRpc(url)) {
          throw new TypeError("Browser fixtures require a dedicated mock RPC.");
        }
        super(url, protocols);
      }
    };
  });

  await startupPage.close();
  return {
    context,
    extensionId: new URL(serviceWorker.url()).host,
    userDataDir
  };
}

export async function cleanupExtension(
  context: BrowserContext,
  userDataDir: string
): Promise<void> {
  await context.close();
  await rm(userDataDir, { recursive: true, force: true });
}

export async function openExtensionPage(
  context: BrowserContext,
  extensionId: string,
  relativePath: string
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${relativePath}`);
  return page;
}

export async function sendRuntimeMessage<T>(
  page: Page,
  message: unknown
): Promise<T> {
  return page.evaluate(
    (payload) =>
      new Promise<T>((resolve, reject) => {
        chrome.runtime.sendMessage(payload, (response: unknown) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }

          const runtimeResponse = response as
            | { ok: true; result: T }
            | { ok: false; error?: { message?: string } }
            | undefined;

          if (!runtimeResponse) {
            reject(new Error("extension returned no response"));
            return;
          }

          if (!runtimeResponse.ok) {
            reject(
              new Error(runtimeResponse.error?.message ?? "runtime message failed")
            );
            return;
          }

          resolve(runtimeResponse.result);
        });
      }),
    message
  );
}

export async function waitForApprovalPage(
  context: BrowserContext,
  existingPages: Set<Page>,
  approvalId?: string
): Promise<Page> {
  const matchesApprovalUrl = (candidate: Page): boolean => {
    if (!candidate.url().includes("approval.html")) {
      return false;
    }
    if (!approvalId) {
      return true;
    }
    return new URL(candidate.url()).searchParams.get("approvalId") === approvalId;
  };
  const approvalPage =
    context.pages().find(
      (candidate) => !existingPages.has(candidate) && matchesApprovalUrl(candidate)
    ) ??
    context.pages().find(
      (candidate) => !existingPages.has(candidate) && !candidate.isClosed()
    ) ??
    (await context.waitForEvent("page", {
      predicate: (candidate) => !existingPages.has(candidate)
    }));

  await approvalPage.waitForURL(
    (url) =>
      url.pathname.endsWith("/approval.html") &&
      (!approvalId || url.searchParams.get("approvalId") === approvalId)
  );
  await approvalPage.waitForLoadState("domcontentloaded");
  return approvalPage;
}

export async function closeApprovalPages(
  context: BrowserContext,
  keep?: Page
): Promise<void> {
  for (const openPage of context.pages()) {
    if (openPage !== keep && openPage.url().includes("approval.html")) {
      await openPage.close().catch(() => undefined);
    }
  }
}

/** `node`: the network in use. Without one, the wallet can't know its address yet. */
export async function createWalletInPopup(popup: Page, password: string, node?: { url: string; chainId: string; gone?: true }): Promise<void> {
  await expect(popup.getByRole("heading", { name: "Xian Wallet" })).toBeVisible();
  await popup.getByRole("button", { name: "Create wallet" }).click();
  await popup.locator("#setup-password").fill(password);
  await popup.locator("#setup-confirm").fill(password);
  await popup.getByRole("button", { name: "Create wallet" }).click();
  await popup.getByRole("button", { name: "Show the words" }).click();
  await popup.getByRole("button", { name: "I saved it" }).click();
  await connect(popup, node);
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
  if (node) await popup.reload();
}

/** The page after the setup while no network answers: to the given one, or later. */
export async function connect(popup: Page, node?: { url: string; chainId?: string; gone?: true }): Promise<void> {
  await expect(popup.getByRole("heading", { name: "Connect to a network" })).toBeVisible();
  if (node) {
    await popup.locator("#connect-rpc-url").fill(node.url);
    await popup.getByText("More settings").click();
    await popup.locator("#connect-name").fill("Test network");
    await popup.getByLabel("Chain ID", { exact: true }).fill(node.chainId ?? await new XianClient({ rpcUrl: node.url }).getChainId());
    await popup.locator("#connect-dashboard-url").fill(node.url);
    await popup.getByRole("button", { name: "Connect" }).click();
  }
  if (node?.gone) {
    await expect(popup.locator(".flash-toast")).toContainText("No answer from this address");
    await expect(popup.locator("#connect-rpc-url")).toHaveValue(node.url);
  }
  if (!node || node.gone) await popup.getByRole("button", { name: "Later" }).click();
  await expect(popup.getByRole("heading", { name: "Connect to a network" })).toHaveCount(0);
}

/** Opens a page of the settings by its name in the list. */
export async function openSettings(popup: Page, page?: string): Promise<void> {
  await popup.getByRole("button", { name: "Settings", exact: true }).click();
  if (page) {
    await popup.getByRole("button", { name: page }).click();
  }
}

export async function waitForInjectedProvider(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => Boolean((window as typeof window & { xian?: { provider?: unknown } }).xian?.provider)
      )
    )
    .toBe(true);
}

/** The names of the mock registry. The expiry of a new one is unknown before `startsAt`. */
type MockNames = Record<string, { account: string; avatar?: string; secondary?: boolean; startsAt?: number; forever?: boolean }>;

const NAME_TERMS: Record<string, string> = { enabled: "True", mint_price: "5", registration_period: "365", forever_price: "60" };

/** The registry's state: its terms, and which names were bought forever. */
function nameState(names: MockNames, key: string): string | undefined {
  const [variable, name] = key.split(":");
  return name === undefined ? NAME_TERMS[key] : variable === "permanent" && names[name]?.forever ? "True" : undefined;
}

function expiryOf(name: MockNames[string] | undefined): string | null {
  return !name || name.forever || Date.now() < (name.startsAt ?? 0) ? null : "2027-12-23 17:25:23.274418";
}

/** What a sent transaction changes in the mock registry. */
function applyNameTransaction(names: MockNames, state: { approved: string }, { payload }: XianSignedTransaction): void {
  const { sender, kwargs } = payload;
  const name = String(kwargs.name);
  switch (`${payload.contract}.${payload.function}`) {
    case "currency.approve":
      state.approved = (kwargs.amount as { __fixed__: string }).__fixed__;
      break;
    case "con_nameservice.mint_name":
      names[name] = { account: sender, secondary: true, startsAt: Date.now() + 3_000, forever: kwargs.forever === true };
      break;
    case "con_nameservice.set_primary_name":
      names[name]!.secondary = false;
      break;
  }
}

/** A contract that answers calls and state reads, and changes with every transaction. */
type MockChain = Pick<ReturnType<typeof mockStaking>, "simulate" | "state" | "apply">;

interface MockFee {
  chiRate?: number | string | null;
  feeMode?: "paid_metered" | "free_metered";
  maxTxChi?: number;
  legacySimulation?: boolean;
}

/** The mock simulator's answer: a balance_of from `balances`, else the estimate (or failure). */
function simulationValue(
  payloadHex: string,
  options?: MockFee & {
    chiEstimate?: number | null;
    balances?: Record<string, string>;
  /** How long the node takes for a balance of XIAN. */
  balanceDelayMs?: number;
    simulationFailure?: string;
    names?: MockNames;
    staking?: MockChain;
  }
): string | null {
  const call = JSON.parse(Buffer.from(payloadHex, "hex").toString("utf8")) as {
    contract?: string;
    function?: string;
    kwargs: { name?: string; address?: string };
  };
  if (options?.names && call.contract === "con_nameservice") {
    const { names } = options;
    const answers: Record<string, unknown> = {
      resolve: names[call.kwargs.name ?? ""]?.account ?? null,
      primary_name: Object.keys(names).find((name) => names[name]!.account === call.kwargs.address && !names[name]!.secondary) ?? null,
      expiry_of: expiryOf(names[call.kwargs.name ?? ""]),
      get_records: { avatar: names[call.kwargs.name ?? ""]?.avatar }
    };
    return base64(JSON.stringify({ status: 0, chi_used: 1, result: answers[call.function ?? ""] }));
  }
  const answer = options?.staking?.simulate(call);
  if (answer !== undefined) return base64(JSON.stringify({ status: 0, chi_used: 1, result: answer }));
  const balance = call.function === "balance_of" ? options?.balances?.[call.contract ?? ""] : undefined;
  if (balance !== undefined) {
    return base64(JSON.stringify({ status: 0, chi_used: 0, result: { __fixed__: balance } }));
  }
  if (options?.chiEstimate == null) {
    return null;
  }
  const answerFee = options.chiRate == null || options.legacySimulation ? null : {
    txFeeMode: options.feeMode ?? "paid_metered",
    chiRate: BigInt(options.chiRate),
    maxTxChi: options.maxTxChi ?? 200_000
  };
  return base64(JSON.stringify({
    status: options.simulationFailure === undefined ? 0 : 1,
    chi_used: options.chiEstimate,
    result: options.simulationFailure,
    ...(answerFee && {
      tx_fee_mode: answerFee.txFeeMode, chi_rate: String(answerFee.chiRate), max_tx_chi: answerFee.maxTxChi,
      estimated_fee: executionFee(options.chiEstimate, answerFee)
    })
  }));
}

export async function startMockRpcServer(options?: MockFee & {
  accountRegistry?: true | "strict";
  /** Addresses of the old network that may get new keys. Needs the strict registry. */
  oldAddresses?: string[];
  /** Public keys of accounts that have sent something before. Needs the strict registry. */
  accountRecords?: Record<string, unknown>;
  chainId?: string;
  contractIrs?: Record<string, string | null>;
  contractMethods?: Record<
    string,
    Array<{ name: string; arguments?: Array<{ name: string; type: string }> }>
  >;
  contractSources?: Record<string, string | null>;
  chiEstimate?: number | null;
  /** The network's name registry; without it, the network has none. */
  names?: MockNames;
  /** The staking of the account; without it, the network has none. */
  staking?: MockChain;
  /** Type and text of values in the state by their whole key; they may change while the test runs. */
  values?: Record<string, ["int" | "decimal", string]>;
  /** Whose XIAN that is. Without them it is that of every address, or of the old ones if there are any. */
  holders?: string[];
  /** Committed XIAN and simulated token balances (decimal text). */
  balances?: Record<string, string>;
  /** Fails every simulated call except balance_of with this result. */
  simulationFailure?: string;
  nextNonce?: number;
  broadcastCheckCode?: number;
  broadcastDeliverCode?: number;
  broadcastLog?: string;
  loseBroadcastAndReceipt?: boolean;
  /** Takes transactions and never answers. */
  holdBroadcast?: boolean;
  /** Where to listen, to come back at the address of a node that was closed. */
  port?: number;
}) {
  const chainId = options?.chainId ?? "xian-local";
  const nextNonce = options?.nextNonce ?? 7;
  const broadcastCheckCode = options?.broadcastCheckCode ?? 0;
  const broadcastDeliverCode = options?.broadcastDeliverCode ?? 0;
  const broadcastLog = options?.broadcastLog ?? "";
  const requests: string[] = [];
  const broadcastTransactions: XianSignedTransaction[] = [];
  const broadcastHashes: string[] = [];
  const allowance = { approved: "0" };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push(`${request.method ?? "GET"} ${url.pathname}${url.search}`);

    if (url.pathname === "/" && request.method === "POST") {
      let body = "";
      request.on("data", chunk => { body += chunk; });
      request.on("end", () => {
        const rpc = JSON.parse(body) as { id: number; method: string; params: { tx: string } };
        const reply = (result: object) => {
          const wire = Buffer.from(rpc.params.tx, "base64");
          const transaction = decodeSubmittedTransaction(wire, "xian_vm_v2") as XianSignedTransaction;
          const hash = createHash("sha256").update(wire).digest("hex").toUpperCase();
          broadcastHashes.push(hash);
          broadcastTransactions.push(transaction);
          options?.staking?.apply(transaction);
          if (options?.names) applyNameTransaction(options.names, allowance, transaction);
          requests.push(`JSON-RPC ${rpc.method}`);
          if (options?.holdBroadcast) return;
          if (options?.loseBroadcastAndReceipt) return json(response, 502, {});
          json(response, 200, { jsonrpc: "2.0", id: rpc.id, result: { hash, ...result } });
        };
        const checkTx = { code: broadcastCheckCode, log: broadcastCheckCode === 0 ? "" : broadcastLog };
        switch (rpc.method) {
          case "broadcast_tx_sync":
            reply(checkTx);
            break;
          case "broadcast_tx_async":
            reply({});
            break;
          case "broadcast_tx_commit":
            reply({
              height: "1",
              check_tx: checkTx,
              tx_result: { code: broadcastDeliverCode, log: broadcastDeliverCode === 0 ? "" : broadcastLog }
            });
            break;
          default:
            json(response, 400, { error: "unsupported method" });
        }
      });
      return;
    }

    switch (url.pathname) {
      case "/genesis":
        json(response, 200, {
          result: {
            genesis: {
              chain_id: chainId
            }
          }
        });
        return;
      case "/status":
        json(response, 200, {
          result: {
            node_info: {
              network: chainId
            }
          }
        });
        return;
      case "/abci_query": {
        const rawPath = url.searchParams.get("path") ?? "\"\"";
        const queryPath = rawPath.replace(/^"/, "").replace(/"$/, "");
        if (options?.accountRegistry && queryPath === "/get/_accounts.policy") {
          const policy = options.accountRegistry === "strict"
            ? { version: 2, transition_chi: 1000, ...(options.oldAddresses ? { enrollment_open: true } : {}) }
            : { version: 1, enrollment_open: true, transition_chi: 1000 };
          json(response, 200, { result: { response: { code: 0, value: base64(JSON.stringify(policy)) } } });
          return;
        }
        if ((options?.oldAddresses || options?.accountRecords) && queryPath.startsWith("/get/_accounts.")) {
          const [variable, address = ""] = queryPath.slice("/get/_accounts.".length).split(":") as [string, string?];
          const record = broadcastTransactions.findLast(({ payload }) => payload.contract === "_accounts" && payload.sender === address)?.payload.kwargs.record
            ?? options.accountRecords?.[address];
          const value = variable === "legacy"
            ? options.oldAddresses?.includes(address) ? "True" : null
            : variable === "records" && record ? JSON.stringify(record) : null;
          json(response, 200, { result: { response: { code: 0, value: value === null ? "AA==" : base64(value) } } });
          return;
        }
        if (queryPath.startsWith("/get_next_nonce/")) {
          json(response, 200, {
            result: {
              response: {
                code: 0,
                value: base64(String(nextNonce))
              }
            }
          });
          return;
        }
        if (queryPath === "/get/__fee_policy" || queryPath === "/get/chi_cost.S:value") {
          const policy = queryPath === "/get/__fee_policy";
          const value = policy ? JSON.stringify({
            tx_fee_mode: options?.feeMode ?? "paid_metered", max_tx_chi: options?.maxTxChi ?? 200_000, max_block_chi: 1_000_000
          }) : String(options?.chiRate);
          json(response, 200, { result: { response: {
            code: 0, key: base64(queryPath.slice("/get/".length)), info: policy ? "dict" : "int", height: "1",
            value: options?.chiRate == null ? null : base64(value)
          } } });
          return;
        }
        if (queryPath.startsWith("/get/currency.balances:")) {
          const holders = options?.holders ?? options?.oldAddresses, holds = !holders || holders.includes(queryPath.slice("/get/currency.balances:".length));
          const balance = holds ? options?.balances?.currency : undefined;
          const value = balance === undefined ? "AA==" : base64(balance);
          setTimeout(() => json(response, 200, { result: { response: { code: 0, info: "decimal", value } } }), options?.balanceDelayMs ?? 0);
          return;
        }
        const term = options?.names && queryPath.startsWith("/get/con_nameservice.") ? nameState(options.names, queryPath.slice("/get/con_nameservice.".length)) : undefined;
        if (term !== undefined) {
          json(response, 200, { result: { response: { code: 0, info: term === "True" ? "bool" : "int", value: base64(term) } } });
          return;
        }
        const key = queryPath.replace(/^\/get\//, "");
        const staked = options?.staking?.state(key);
        const stored = options?.values?.[key] ?? (staked === undefined ? undefined : ["decimal", staked]);
        if (stored !== undefined) {
          json(response, 200, { result: { response: { code: 0, info: stored[0], value: base64(stored[1]!) } } });
          return;
        }
        if (queryPath.startsWith("/get/currency.approvals:")) {
          json(response, 200, { result: { response: { code: 0, info: "decimal", value: base64(allowance.approved) } } });
          return;
        }
        if (queryPath.startsWith("/simulate_tx/")) {
          json(response, 200, {
            result: {
              response: {
                code: 0,
                value: simulationValue(queryPath.slice("/simulate_tx/".length), options)
              }
            }
          });
          return;
        }
        if (queryPath.startsWith("/contract_methods/")) {
          const contract = queryPath.slice("/contract_methods/".length);
          json(response, 200, {
            result: {
              response: {
                code: 0,
                value: base64(
                  JSON.stringify({
                    methods: options?.contractMethods?.[contract] ?? []
                  })
                )
              }
            }
          });
          return;
        }
        if (queryPath.startsWith("/contract_source/")) {
          const contract = queryPath.slice("/contract_source/".length);
          const source = options?.contractSources?.[contract] ?? null;
          json(response, 200, {
            result: {
              response: {
                code: 0,
                value: source == null ? null : base64(source)
              }
            }
          });
          return;
        }
        if (queryPath.startsWith("/contract_ir/")) {
          const contract = queryPath.slice("/contract_ir/".length);
          const ir = options?.contractIrs?.[contract] ?? null;
          json(response, 200, {
            result: {
              response: {
                code: 0,
                value: ir == null ? null : base64(ir)
              }
            }
          });
          return;
        }
        json(response, 200, {
          result: {
            response: {
              code: 0,
              value: "AA=="
            }
          }
        });
        return;
      }
      case "/tx": {
        const hash = (url.searchParams.get("hash") ?? "").replace(/^0x/i, "").toUpperCase();
        if (options?.loseBroadcastAndReceipt || !broadcastHashes.includes(hash)) {
          json(response, 200, { error: { code: -32603, message: "transaction not found" } });
          return;
        }
        json(response, 200, {
          result: {
            hash,
            height: "1",
            tx_result:
              broadcastDeliverCode === 0
                ? { code: 0, log: "" }
                : {
                    code: broadcastDeliverCode,
                    log: "",
                    data: base64(JSON.stringify({ status: broadcastDeliverCode, result: broadcastLog }))
                  }
          }
        });
        return;
      }
      default:
        json(response, 404, {
          error: `unsupported test RPC route: ${url.pathname}`
        });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(options?.port ?? 0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;

  return {
    chainId,
    nextNonce,
    broadcastHashes,
    requests,
    broadcastTransactions,
    url: `http://127.0.0.1:${address.port}`,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  };
}

export async function startDappServer(htmlBody?: string) {
  const markup =
    htmlBody ??
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Xian Wallet Test Dapp</title>
  </head>
  <body>
    <main>
      <h1>Xian Wallet Test Dapp</h1>
      <p id="status">ready</p>
    </main>
  </body>
</html>`;

  const server = createServer(
    (_request: IncomingMessage, response: ServerResponse) => {
      html(response, 200, markup);
    }
  );

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  };
}

/** The browser ends the background of an extension whenever it is idle. */
export async function stopBackground(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await cdp.detach();
}
