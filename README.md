# xian-wallet-browser

`xian-wallet-browser` is the browser-wallet product workspace for Xian. It
owns the reusable wallet domain layer (`@xian-tech/wallet-core`) and the
concrete browser-extension wallet that consumes it. The official JS / TS
SDK lives in the sibling [`xian-js`](../xian-js) repo; this repo is the
*product* on top of those primitives.

Transfers and contract calls target `xian_vm_v2`. Enter exact amounts as decimal
text. The trade screen uses the SDK's fixed-point quotes, compares balances
and allowances exactly, and displays the minimum amount included in the swap.
Dapps can pass tagged numeric arguments on all supported browsers. Native
`bigint` in extension messages uses structured cloning on Chromium 148 and newer.

Native XIAN offers **Send → Send privately** and **Receive → Receive privately**. Enable an explicitly trusted validating-node profile and create or restore the private wallet. Share each one-time invoice with one payer as a plain-text `.xmi` file or by copying its complete text. Compare its SHA-256 fingerprint over a channel you trust.

Open **Settings → Private XIAN** to check a finalized balance, save an encrypted backup, add XIAN, or withdraw. Funding and withdrawals are public. Funding requires separate reviews for the exact public allowance and the deposit. After reopening the page, enter the amount and choose **Use existing exact allowance** to verify a previously finalized approval. The public account pays transaction fees. **Manual budget** keeps the draft on-device. For a public allowance or its revocation, **Estimate with validating node** sends the public approval and fee payer to the trusted node before signing. Deposits, private payments and withdrawals use local manual budgets. The wallet checks the numeric budget against the transaction limit from the selected validating node during preparation and again before signing. Half of unused chi is charged. Keep the encrypted backup and its password separately. [Private wallet workflow](../xian-docs-web/tools/xian-wallet-browser.md#private-xian)

## Product Shape

```mermaid
flowchart LR
  Core["@xian-tech/wallet-core"] --> Extension["MV3 wallet extension"]
  SDK["xian-js client and provider"] --> Core
  Extension --> Popup["Popup and approval UI"]
  Extension --> Background["Background service worker"]
  Extension --> Content["Content and inpage bridge"]
  Dapp["Dapp"] --> Content
  Content --> Provider["Injected provider"]
  Provider --> Background
  Background --> Node["Xian node"]
```

## Quick Start

This repo consumes `@xian-tech/client`, `@xian-tech/dex`, and `@xian-tech/provider` from the
sibling `xian-js` checkout. The expected local layout is:

```text
.../xian/
  xian-js/
  xian-wallet-browser/
```

Build the SDK workspace first, then the wallet:

```bash
cd ../xian-js
npm install
npm run build

cd ../xian-wallet-browser
npm install
npm run validate
```

Browser-level wallet checks:

```bash
npx playwright install chromium
npm run test:browser --workspace xian-wallet-extension
npm run test:visual  --workspace xian-wallet-extension
```

To exercise a real transfer through the extension, set `XIAN_LIVE_SDK_RPC`
to a disposable free-metered V2 node and `XIAN_WALLET_TEST_FUNDING_KEY` to a
funded development key. Then run
`npm run test:browser --workspace xian-wallet-extension -- live-node.spec.ts`.

## Product Workflows

The browser wallet has two layers:

- `@xian-tech/wallet-core` owns key material, account state, approval policy,
  durable request state, and transaction classification.
- `xian-wallet-extension` owns MV3 background / content / inpage transport,
  popup UI, approval UI, and browser storage.

Typical user-facing flows covered by this repo:

Simple sends normalize hex public-key recipients to their spendable lowercase
spelling before review. Direct transfers and swaps remain bound to the reviewed
account and network, including when another wallet page changes settings.
Changing either requires a fresh review. Advanced call arguments retain their
exact values.

If a direct transfer, advanced call or swap is pending, the popup closes
the review. Check Activity for the original outcome before preparing
another transaction.

| Flow | Owned by | Notes |
| --- | --- | --- |
| Create / restore wallet | `wallet-core`, popup UI | mnemonic and private-key handling stays inside the wallet |
| Lock / unlock | `wallet-core`, extension storage | UI transport must not expose secrets while locked |
| Connect dapp | content / inpage bridge, approval UI | exposes `window.xian` / provider methods from `xian-js` |
| Sign message | provider bridge, approval UI | signs the v1 chain/account-bound Xian message envelope; dapps receive only the signature |
| Prepare / sign / send tx | provider bridge, `@xian-tech/client` | automatic sends reserve ordered nonces; prebuilt same-nonce broadcasts cannot run concurrently |
| Swap tokens | `wallet-core`, popup UI | in-wallet DEX swap through `con_dex` with reserve-based quotes, slippage, deadline, and automatic approval |
| Watch asset | provider bridge, token registry UI | lets dapps request token tracking |
| Network switching | popup UI, provider events | emits provider chain changes for connected dapps |
| Review activity | popup UI | pulls indexed transaction history where available and keeps a local fallback for submitted txs |

When a dapp requests a receipt for an approved call, a receipt timeout returns
the observed admission and transaction hash with `finalized: false`.

Load the extension locally after building:

```bash
npm run build --workspace xian-wallet-extension
```

Then open the browser extension management page, enable developer mode, and
load `apps/wallet-extension/dist` as an unpacked extension. Use a local node
from `xian-stack` or an explicitly configured custom RPC in the wallet network
settings.

RPC presets require HTTP or HTTPS URLs. Remote HTTP endpoints require explicit
HTTP opt-in; loopback HTTP endpoints work without that opt-in.
Set the expected chain ID even when using a local RPC proxy. Account security
and Receive check it against the node before using its account registry.

For dapp testing, pair it with the `xian-js` browser example:

```bash
cd ../xian-js
npm run dev --workspace example-browser-dapp
```

The extension injects the provider into pages through the same public
contract that dapps consume:

```ts
const wallet = await window.xian?.provider?.request({
  method: "xian_requestAccounts",
});
```

## Principles

- **Browser wallets are product code.** They are not SDK examples. UX,
  approvals, permissions, recovery, and storage decisions live here.
- **Provider / client contract lives in `xian-js`.** Changes to the wallet
  provider or client contract land in `xian-js` first; this repo consumes
  them.
- **Domain logic in `wallet-core`.** Custody, recovery, approvals, durable
  request state, and provider enforcement live in
  `@xian-tech/wallet-core`. They must remain transport- and UI-agnostic.
- **Extension transport and UI stay out of `wallet-core`.** MV3 background
  / content / popup transport and the wallet UI live in
  `apps/wallet-extension/`, not in the core package.
- **One look for popup, approvals and private payments.** Colours, type and
  controls come from `public/base.css`; `src/popup/*-view.ts` turn state into
  markup and `src/popup/index.ts` wires it up. Red is kept for signing and for
  what needs the user. The theme uses `light-dark()`, so the extension needs
  Chrome 123 or newer.
- **Independent release cadence.** `xian-js` and `xian-wallet-browser`
  release independently. Local development uses npm `overrides` to point
  at the sibling SDK; published artifacts resolve SDK deps from npm.

## Key Directories

- `packages/wallet-core/` — `@xian-tech/wallet-core`: reusable wallet
  domain logic for custody, recovery, approvals, durable request state,
  and provider enforcement.
- `apps/wallet-extension/` — the MV3 browser-extension wallet built on
  `@xian-tech/wallet-core` and the SDK packages.
- `docs/` — repo-local architecture, backlog, QA checklist, UX review,
  release notes.

## Release Model

- Releases are tag-based, `vX.Y.Z`.
- Versions are lock-stepped inside this repo, but not across all JS repos.
- Local development uses root `overrides` to consume `xian-js` from the
  sibling checkout.
- Published artifacts resolve `@xian-tech/client` and
  `@xian-tech/provider` from npm.

## Validation

```bash
npm install
npm run validate

# Browser-level coverage (Playwright)
npx playwright install chromium
npm run test:browser --workspace xian-wallet-extension
npm run test:visual  --workspace xian-wallet-extension
```

## Related Docs

- [AGENTS.md](AGENTS.md) — repo-specific guidance for AI agents and contributors
- [docs/README.md](docs/README.md) — index of internal docs
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — major components and dependency direction
- [docs/BACKLOG.md](docs/BACKLOG.md) — open work and follow-ups
- [docs/RELEASING.md](docs/RELEASING.md) — tag-based release process
- [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md) — pre-release QA checklist
- [docs/UX_REVIEW.md](docs/UX_REVIEW.md) — UX review notes
- [`../xian-js/README.md`](../xian-js/README.md) — official JS / TS SDK consumed by this repo

The background service worker binds provider calls and status polling to the
browser-supplied frame origin. Content scripts can send only those provider
messages; wallet management and approval controls require the extension’s
packaged popup or approval page. Opaque frame origins are rejected.

## Hybrid Xian accounts

In **Settings → Hybrid account keys**, create a native hybrid account or enroll an eligible existing address. Save and reopen the encrypted master backup with a password of at least 12 characters before submitting a transition. Fund the displayed native address for the registration fee on metered networks. Check the status and activate the confirmed account. Keep the master offline. Rotation and recovery both require the current recovery credential from the encrypted master or recovery backup. This workflow is private to the extension UI.

Receive verifies the selected address against the committed account policy before showing its QR code. On a strict network, create or restore and activate a hybrid account before accepting payments. Use the address displayed during native creation only to prefund registration.
