# @xian-tech/wallet-core

Reusable wallet-domain logic for Xian browser wallets.

This package lives in `xian-wallet-browser` and depends on the official
`@xian-tech/client` and `@xian-tech/provider` packages from the sibling `xian-js` repo.

It is intentionally UI-agnostic. It owns:

- wallet state models
- key encryption and recovery helpers, including BIP39-based recovery phrases
- approval rendering helpers
- the wallet controller that enforces provider permissions, approvals, durable
  request lifecycle, network-preset management, versioned external-message
  signing, and ordered transaction flow

The controller caches a network client so concurrent automatic sends share the
SDK nonce reservation manager. Prebuilt explicit-nonce transactions are
snapshots; concurrent broadcasts with the same chain, sender, and nonce are
rejected.

It does not own browser-extension transport, popup rendering, or injected-page
bridges. Those stay in app-level code such as `apps/wallet-extension/`.

```mermaid
flowchart LR
  Extension["Wallet extension app"] --> Core["wallet-core"]
  Core --> Custody["Key encryption and recovery"]
  Core --> Approvals["Approval policy"]
  Core --> Requests["Durable request lifecycle"]
  Core --> Networks["Network presets"]
  Core --> Provider["Provider enforcement"]
  Provider --> Client["@xian-tech/client"]
```

## Wallet encryption and session persistence

Vaults and version-2 encrypted backups use AES-256-GCM and PBKDF2-SHA256 at
600,000 iterations. Readers require explicit iteration metadata and accept
600,000 through 2,000,000 iterations. Ordinary writes reject changed
encryption contexts and removed records. Atomic `replaceState(expected, next)`
protects account updates against concurrent changes.
The controller marks explicit setup/import with `saveState(state, { replace: true })`
so a deliberate wallet replacement remains possible.

Session persistence serializes saves and deletion. Lock invalidates pending
reads and writes, so an earlier operation cannot restore an obsolete session.
