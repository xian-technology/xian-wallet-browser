import { afterEach, describe, expect, it, vi } from "vitest";
import { LostAnswerError, sendRuntimeMessage } from "./messages";

/** A browser whose background ends without an answer, for the reason it gives. */
function browserSaying(message: string) {
  vi.stubGlobal("chrome", {
    runtime: { lastError: { message }, sendMessage: (_message: unknown, answer: () => void) => answer() }
  });
}

describe("a message without an answer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("may have been carried out if the background got it", async () => {
    browserSaying("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
    await expect(sendRuntimeMessage({ type: "wallet_lock" })).rejects.toBeInstanceOf(LostAnswerError);
  });

  it("was not carried out if nobody got it", async () => {
    browserSaying("Could not establish connection. Receiving end does not exist.");
    const error = await sendRuntimeMessage({ type: "wallet_lock" }).catch((reason: unknown) => reason);
    expect(error).not.toBeInstanceOf(LostAnswerError);
    expect(error).toMatchObject({ message: "Could not establish connection. Receiving end does not exist." });
  });
});
