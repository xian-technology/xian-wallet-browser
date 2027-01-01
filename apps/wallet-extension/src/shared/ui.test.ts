import { describe, expect, it } from "vitest";

import { renderEstimatedFee } from "./ui";

describe("transaction fee review", () => {
  const meter = { estimated: 255, supply: 256 };
  const rate = { chiRate: "20", maxTxChi: 256 };

  it("separates the estimate and the capped budget", () => {
    const feePolicy = { ...rate, txFeeMode: "paid_metered" as const };
    const html = renderEstimatedFee({ ...meter, estimatedFee: "12.75", feePolicy });
    expect(html).toContain("255 (~12.75 XIAN)");
    expect(html).toContain("256 (~12.8 XIAN)");
    expect(html).toContain("Budget");
  });

  it("shows free metering only for a known free policy", () => {
    const feePolicy = { ...rate, txFeeMode: "free_metered" as const };
    const html = renderEstimatedFee({ ...meter, estimatedFee: "0", feePolicy });
    expect(html).toContain("255 (0 XIAN)");
    expect(html).toContain("256 (0 XIAN)");
    const unknown = renderEstimatedFee({ ...meter, estimatedFee: null, feePolicy: null });
    expect(unknown).toContain("255 (fee unavailable)");
    expect(unknown).not.toContain("0 XIAN");
  });
});
