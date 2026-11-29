import {
  createMatRiCTProver,
  executeMatRiCTWallet,
  loadMatRiCTHistory,
} from "@xian-tech/client/matrict";
import {
  privateHistoryOptions,
  type PrivateWalletPlatform,
} from "@xian-tech/client/matrict-product";

let prover: ReturnType<typeof createMatRiCTProver> | undefined;
async function localProver() {
  if (!prover) {
    prover = (async () => {
      const response = await fetch(
        chrome.runtime.getURL("matrict-prover.wasm"),
      );
      if (!response.ok)
        throw Error("Packaged private wallet prover unavailable");
      return createMatRiCTProver(new Uint8Array(await response.arrayBuffer()));
    })().catch((error) => {
      prover = undefined;
      throw error;
    });
  }
  return prover;
}
export const privateEngine: Pick<PrivateWalletPlatform, "execute" | "history"> =
  {
    execute: async (request) =>
      executeMatRiCTWallet(request, { prover: await localProver() }),
    history: async (pin) => {
      const history = await loadMatRiCTHistory(privateHistoryOptions(pin));
      return { history, height: String(history.height) };
    },
  };
