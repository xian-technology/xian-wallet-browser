import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { APPROVE_DELAY_MS, holdApproveButton } from "./approve-delay";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

it("releases the approve button after the approval was visible long enough", () => {
  const button = { disabled: false };
  holdApproveButton(button, "a");
  vi.advanceTimersByTime(APPROVE_DELAY_MS - 1);
  expect(button.disabled).toBe(true);
  vi.advanceTimersByTime(1);
  expect(button.disabled).toBe(false);
});

it("counts the time across renders but starts again for another approval", () => {
  holdApproveButton({ disabled: false }, "b");
  vi.advanceTimersByTime(300);
  const rendered = { disabled: false };
  holdApproveButton(rendered, "b");
  expect(rendered.disabled).toBe(true);
  vi.advanceTimersByTime(200);
  expect(rendered.disabled).toBe(false);

  const later = { disabled: false };
  holdApproveButton(later, "b");
  expect(later.disabled).toBe(false);
  holdApproveButton(later, "c");
  expect(later.disabled).toBe(true);
});

it("stays disabled when the release is cancelled", () => {
  const button = { disabled: false };
  const cancel = holdApproveButton(button, "d");
  cancel();
  vi.advanceTimersByTime(APPROVE_DELAY_MS * 2);
  expect(button.disabled).toBe(true);
});
