import { ProviderUnauthorizedError } from "@xian-tech/provider";
import type { ApprovalContext, PopupState } from "./types.js";

/** Preserve the account and network the wallet page showed before signing. */
export function signingContextForPopup(state: PopupState): ApprovalContext {
  if (!state.publicKey || !state.activeNetworkId) {
    throw new ProviderUnauthorizedError("wallet signing context is unavailable");
  }
  return {
    account: state.publicKey,
    network: {
      presetId: state.activeNetworkId,
      rpcUrl: state.rpcUrl,
      configuredChainId: state.configuredChainId,
      chainId: state.chainId
    }
  };
}

/**
 * Whether the page now shows another account or network, so that what was typed
 * for the last one has to go. A node that did not say its chain, before or now,
 * is no other network; signing itself still compares the chain.
 */
export function popupSigningContextChanged(previous: PopupState | null, next: PopupState): boolean {
  if (!previous?.publicKey || !next.publicKey) return false;
  const chainKnown = Boolean(previous.chainId && next.chainId);
  const shown = (state: PopupState) =>
    JSON.stringify(signingContextForPopup(chainKnown ? state : { ...state, chainId: undefined }));
  return shown(previous) !== shown(next);
}
