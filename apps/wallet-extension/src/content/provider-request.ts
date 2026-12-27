import { errorFromSerializedWalletError } from "@xian-tech/wallet-core";

import type {
  ProviderRequestRuntimeMessage,
  ProviderRequestRuntimeResult,
  ProviderRequestStatusRuntimeMessage
} from "../shared/messages";

const POLL_INTERVAL_MS = 500;
/** Ten seconds without the worker; Chromium starts a stopped one within one. */
const MAX_LOST_POLLS = 20;

type Send = (
  message: ProviderRequestRuntimeMessage | ProviderRequestStatusRuntimeMessage
) => Promise<ProviderRequestRuntimeResult>;

/**
 * Hands a site's request to the wallet and resolves to the answer. The browser
 * may stop the wallet's worker at any time, which loses the message under way
 * but not the request: a lost message is therefore no answer.
 */
export async function askWallet(
  message: ProviderRequestRuntimeMessage,
  send: Send,
  wait: (durationMs: number) => Promise<void>
): Promise<unknown> {
  let problem: unknown = new Error("provider request is no longer active");
  // Sent once only: a rule can carry out a request without storing it.
  let current = await send(message).catch((error: unknown) => {
    problem = error;
    return null;
  });
  const immediate = current !== null && current.status !== "pending";

  const status: ProviderRequestStatusRuntimeMessage = {
    type: "provider_request_status",
    origin: message.origin,
    requestId: message.requestId
  };
  for (let lost = 0; current === null || current.status === "pending"; ) {
    await wait(POLL_INTERVAL_MS);
    try {
      current = await send(status);
      lost = 0;
    } catch (error) {
      lost += 1;
      if (lost === MAX_LOST_POLLS) {
        throw error;
      }
    }
  }
  if (!immediate) {
    // Only now that the answer is here may the wallet forget it; it also does so by itself after a while.
    void send({ ...status, consume: true }).catch(() => undefined);
  }

  switch (current.status) {
    case "fulfilled":
      return current.result;
    case "rejected":
      throw errorFromSerializedWalletError(current.error);
    case "not_found":
      throw problem;
  }
}
