import { describe, expect, it, vi } from "vitest";

import type { ProviderRequestRuntimeMessage, ProviderRequestRuntimeResult } from "../shared/messages";
import { askWallet } from "./provider-request";

const REQUEST: ProviderRequestRuntimeMessage = {
  type: "provider_request", origin: "https://site.example", requestId: "one", request: { method: "xian_requestAccounts" }
};
const PENDING: ProviderRequestRuntimeResult = { status: "pending", approvalId: "approval" };
const STOPPED = new Error("the message channel closed before a response was received");
const wait = async () => undefined;

/** A wallet that keeps an answer until it is collected; `lost` names the messages whose reply gets lost. */
function wallet(started: ProviderRequestRuntimeResult, answered: ProviderRequestRuntimeResult, lost: number[]) {
  const log: string[] = [];
  let stored: ProviderRequestRuntimeResult = { status: "not_found" };
  const send = vi.fn(async (message: { type: string; consume?: boolean }) => {
    log.push(message.consume ? "collect" : message.type === "provider_request" ? "start" : "ask");
    let reply = message.type === "provider_request" ? (stored = started) : stored;
    if (message.consume) stored = { status: "not_found" };
    else if (log.length >= 3 && stored.status === "pending") reply = stored = answered;
    if (lost.includes(log.length)) throw STOPPED;
    return reply;
  });
  return { send, log, stored: () => stored };
}

describe("a request of a site", () => {
  it("gets the answer the wallet has at once without asking for it", async () => {
    const { send, log } = wallet({ status: "fulfilled", result: ["account"] }, PENDING, []);
    await expect(askWallet(REQUEST, send, wait)).resolves.toEqual(["account"]);
    expect(log).toEqual(["start"]);
  });

  // Told of a failure, a site asks again while the first question is still open: the user would pay twice.
  it.each([
    ["none", []], ["the start", [1]], ["a question", [2]], ["the answer", [3]], ["several in a row", [1, 2, 3, 4, 5]], ["the collection", [4]]
  ])("gets the user's yes also when the browser stops the worker and loses %s", async (_lost, lost) => {
    const { send, stored } = wallet(PENDING, { status: "fulfilled", result: "sent" }, lost);
    await expect(askWallet(REQUEST, send, wait)).resolves.toBe("sent");
    await vi.waitFor(() => expect(stored()).toEqual({ status: "not_found" }));
    expect(send.mock.calls.filter(([message]) => message.type === "provider_request")).toHaveLength(1);
  });

  it("gets the user's no with its code", async () => {
    const error = { name: "ProviderUnauthorizedError", code: 4100, message: "user rejected the request" };
    const { send } = wallet(PENDING, { status: "rejected", error }, [3]);
    await expect(askWallet(REQUEST, send, wait)).rejects.toMatchObject(error);
  });

  it("fails with the first problem when the wallet never registered it", async () => {
    const send = vi.fn().mockRejectedValueOnce(STOPPED).mockResolvedValue({ status: "not_found" });
    await expect(askWallet(REQUEST, send, wait)).rejects.toBe(STOPPED);
    expect(send.mock.calls.filter(([message]) => message.type === "provider_request")).toHaveLength(1);
  });

  it("waits for a user who takes long, however often the browser stops the worker meanwhile", async () => {
    const { send } = wallet(PENDING, PENDING, Array.from({ length: 40 }, (_, i) => 2 * i + 2));
    let waited = 0;
    const slowly = async () => {
      if (++waited === 90) send.mockResolvedValue({ status: "fulfilled", result: "sent" });
    };
    await expect(askWallet(REQUEST, send, slowly)).resolves.toBe("sent");
  });

  it("fails when the wallet stays away, as after an update of the extension", async () => {
    const gone = new Error("Extension context invalidated.");
    const send = vi.fn().mockResolvedValueOnce(PENDING).mockRejectedValue(gone);
    await expect(askWallet(REQUEST, send, wait)).rejects.toBe(gone);
    expect(send).toHaveBeenCalledTimes(21);
  });
});
