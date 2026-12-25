# Apps

## Purpose

Wallet apps built on `@xian-tech/wallet-core`.

## Contents

- [wallet-extension/](wallet-extension/README.md) — the Xian browser wallet, a Manifest V3
  extension

```mermaid
flowchart LR
  WalletCore["@xian-tech/wallet-core"] --> Extension["wallet-extension"]
  Extension --> Browser["Browser extension runtime"]
  Extension --> Provider["Injected Xian provider"]
```
