import { describe, expect, it, vi } from "vitest";
import { reportSummaryEnabled } from "../src/reportSummaryAvailability";

describe("report summary operator switch", () => {
  it.each([undefined, null, {}, { enabled: false }, { enabled: "true" }, { enabled: 1 }])("fails closed for %j", async (value) => {
    expect(await reportSummaryEnabled(async () => value)).toBe(false);
  });
  it("reads every request and only accepts true", async () => {
    const read = vi.fn().mockResolvedValueOnce({ enabled: true }).mockResolvedValueOnce({ enabled: false });
    expect(await reportSummaryEnabled(read)).toBe(true);
    expect(await reportSummaryEnabled(read)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("disables AI on a read error", async () => {
    expect(await reportSummaryEnabled(async () => { throw new Error("private details"); })).toBe(false);
  });
});
