import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReportSummaryInput, parseReportSummary } from "../../src/report/summarizer";
import type { ReportSummaryInput } from "../../src/report/types";
import { calculateReportPeriods, createReportData } from "../../src/utils/report";
import { createReportSummaryHandler, parseReportSummaryRequest } from "../src/reportSummary";
import { ServerConfigurationError, type ReportSummaryProvider } from "../src/reportSummaryProvider";
import { createReportSummaryProvider } from "../src/reportSummaryProviderFactory";

function inputFixture() {
  return createReportSummaryInput(createReportData([{
    libraryId: "central", enteredAt: new Date("2026-09-06T01:00:00Z"),
    exitedAt: new Date("2026-09-06T03:00:00Z"), stayMinutes: 120,
    concentrationScore: 7, anxietyScore: 3, fatigueScore: 5, selfCriticismScore: 2,
    actualTaskText: "実装", note: "メモ",
  }], calculateReportPeriods("2026-09-07", 7)!, new Map([["central", "中央図書館"]])), true);
}

function periodFixture(days: number) {
  return createReportSummaryInput(
    createReportData([], calculateReportPeriods("2026-09-07", days)!, new Map()),
    false,
  );
}

function withDayChange(
  key: "target" | "comparison",
  change: (day: ReportSummaryInput["target"]["days"][number]) => ReportSummaryInput["target"]["days"][number],
): ReportSummaryInput {
  const input = inputFixture();
  return { ...input, [key]: { ...input[key], days: input[key].days.map((day, index) => index === 0 ? change(day) : day) } };
}
const summary = {
  daily: [{ date: "2026-09-06", workSummary: "実装を進めた。", noteSummary: "メモを残した。" }],
  workSummary: "実装", noteSummary: "記録", overview: "振り返り",
};

describe("reportSummary HTTP handler", () => {
  const verifyIdToken = vi.fn();
  const generate = vi.fn<ReportSummaryProvider["generate"]>();
  const fakeProvider: ReportSummaryProvider = { generate };
  const getProvider = vi.fn<() => ReportSummaryProvider>();
  const logError = vi.fn();
  const isEnabled = vi.fn();
  const getDisclosure = vi.fn();
  const handler = createReportSummaryHandler({ verifyIdToken, getProvider, logError, isEnabled, getDisclosure });
  beforeEach(() => {
    vi.resetAllMocks();
    isEnabled.mockResolvedValue(true);
    getDisclosure.mockReturnValue({ id: "consent-v1", providerName: "Test AI", dataHandling: "Test policy" });
    verifyIdToken.mockResolvedValue({ uid: "private-uid", email: "private@example.test" });
    getProvider.mockReturnValue(fakeProvider);
    generate.mockResolvedValue(JSON.stringify(summary));
  });
  async function call(body: unknown = { input: inputFixture() }, authorization: string | undefined = "Bearer valid-token", method = "POST") {
    const response = { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await handler({ method, headers: authorization === undefined ? {} : { authorization, "x-report-summary-consent": "consent-v1" }, body }, response);
    return response;
  }

  it.each(["PUT", "DELETE", "OPTIONS"])("%s → 405", async (method) => {
    const response = await call(undefined, undefined, method);
    expect(response.status).toHaveBeenCalledWith(405);
    expect(response.set).toHaveBeenCalledWith("Allow", "GET, POST");
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("authenticated GET returns disclosure without reading records or calling the LLM", async () => {
    const response = await call(undefined, "Bearer valid-token", "GET");
    expect(response.json).toHaveBeenCalledWith({ enabled: true, disclosure: getDisclosure() });
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("authenticates GET before disclosing state", async () => {
    verifyIdToken.mockRejectedValue(new Error("invalid"));
    expect((await call(undefined, "Bearer invalid", "GET")).status).toHaveBeenCalledWith(401);
    expect(isEnabled).not.toHaveBeenCalled();
  });
  it("disabled switch blocks POST before constructing any provider", async () => {
    isEnabled.mockResolvedValue(false);
    const response = await call();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: "SUMMARY_DISABLED" }));
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("failed availability check never sends data or logs details", async () => {
    isEnabled.mockRejectedValue(new Error("private record"));
    expect((await call()).status).toHaveBeenCalledWith(503);
    expect(getProvider).not.toHaveBeenCalled();
    expect(JSON.stringify(logError.mock.calls)).not.toContain("private record");
  });
  it.each([undefined, "previous-provider-consent"])("missing/stale consent %s blocks sending", async (consent) => {
    const response = { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler({ method: "POST", headers: { authorization: "Bearer valid-token", ...(consent ? { "x-report-summary-consent": consent } : {}) }, body: { input: inputFixture() } }, response);
    expect(response.status).toHaveBeenCalledWith(409);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it.each(["", "Basic token", "Bearer", "Bearer token extra"])("missing/malformed token %s → 401", async (token) => {
    const response = await call(undefined, token);
    expect(response.status).toHaveBeenCalledWith(401);
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("Authorization headerなし → 401", async () => {
    const response = { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler({ method: "POST", headers: {}, body: { input: inputFixture() } }, response);
    expect(response.status).toHaveBeenCalledWith(401);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("invalid token / verification failure → 401", async () => {
    verifyIdToken.mockRejectedValue(new Error("private auth error"));
    const response = await call();
    expect(response.status).toHaveBeenCalledWith(401);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });
  it.each([null, [], {}, { input: null }, { input: [] }, { input: inputFixture(), provider: "client-provider" }, { input: inputFixture(), model: "client-model" }, { input: inputFixture(), instructions: "client-prompt" }])("invalid body → 400", async (body) => {
    const response = await call(body);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("valid request → fake provider → unwrapped, frontend-compatible 200", async () => {
    const input = inputFixture();
    const response = await call({ input });
    expect(verifyIdToken).toHaveBeenCalledWith("valid-token");
    expect(getProvider).toHaveBeenCalledExactlyOnceWith();
    expect(generate).toHaveBeenCalledExactlyOnceWith(input);
    expect(verifyIdToken.mock.invocationCallOrder[0]).toBeLessThan(getProvider.mock.invocationCallOrder[0]!);
    expect(getProvider.mock.invocationCallOrder[0]).toBeLessThan(generate.mock.invocationCallOrder[0]!);
    expect(JSON.stringify(generate.mock.calls)).not.toMatch(/private-uid|private@example/);
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(summary);
    expect(parseReportSummary(response.json.mock.calls[0]![0])).toEqual(summary);
    expect(response.set).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it.each([
    undefined, "", "not JSON", "null", "{}",
    JSON.stringify({ ...summary, overview: 7 }),
    JSON.stringify({ ...summary, extra: "not allowed" }),
    JSON.stringify({ ...summary, daily: [{ date: "2026-09-06" }] }),
    JSON.stringify({ ...summary, daily: [{ ...summary.daily[0], date: "2026-08-30" }] }),
    JSON.stringify({ ...summary, daily: [{ ...summary.daily[0], date: "2026-09-07" }] }),
    JSON.stringify({ ...summary, daily: [summary.daily[0], summary.daily[0]] }),
    JSON.stringify({ ...summary, daily: [] }),
  ])("invalid model JSON/schema/dates → 502", async (output) => {
    generate.mockResolvedValue(output);
    const response = await call();
    expect(response.status).toHaveBeenCalledWith(502);
    expect(response.json).toHaveBeenCalledWith({ error: "Summary generation failed" });
    expect(logError).toHaveBeenCalledWith("Report summary generation or output validation failed");
  });
  it("provider failure → 502 without leaking internal errors", async () => {
    generate.mockRejectedValue(new Error("sensitive upstream details"));
    const response = await call();
    expect(response.status).toHaveBeenCalledWith(502);
    expect(JSON.stringify([response.json.mock.calls, logError.mock.calls])).not.toContain("sensitive");
  });
  it("server configuration error → 500", async () => {
    generate.mockRejectedValue(new ServerConfigurationError("Missing project ID"));
    expect((await call()).status).toHaveBeenCalledWith(500);
    expect(logError).toHaveBeenCalledWith("Missing project ID");
  });
  it("unknown provider from factory → 500 without leaking configuration values", async () => {
    const vertexGemini = vi.fn(() => ({ project: "unused", location: "unused", model: "unused" }));
    getProvider.mockImplementation(() => createReportSummaryProvider("sensitive-unknown-provider", { vertexGemini, localOllama: () => ({ baseUrl: "http://127.0.0.1:11434", model: "test" }) }));
    const response = await call();
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({ error: "Server configuration error" });
    expect(logError).toHaveBeenCalledExactlyOnceWith("Unsupported REPORT_SUMMARIZER_PROVIDER");
    expect(getProvider).toHaveBeenCalledExactlyOnceWith();
    expect(generate).not.toHaveBeenCalled();
    expect(vertexGemini).not.toHaveBeenCalled();
    expect(JSON.stringify([response.json.mock.calls, logError.mock.calls])).not.toContain("sensitive");
  });
  it("missing runtime project before token verification → 500", async () => {
    verifyIdToken.mockRejectedValue(new ServerConfigurationError("Missing runtime project ID"));
    expect((await call()).status).toHaveBeenCalledWith(500);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("no work days accepts an empty daily array", async () => {
    const input = createReportSummaryInput(createReportData([], calculateReportPeriods("2026-09-07", 7)!, new Map()), false);
    generate.mockResolvedValue(JSON.stringify({ ...summary, daily: [] }));
    expect((await call({ input })).status).toHaveBeenCalledWith(200);
  });
  it("local Ollama output goes through the same HTTP validation without calling Vertex", async () => {
    const localOllama = vi.fn(() => ({ baseUrl: "http://127.0.0.1:11434", model: "local-test" }));
    const vertexGemini = vi.fn(() => ({ project: "unused", location: "unused", model: "unused" }));
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(summary) } })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      getProvider.mockImplementation(() => createReportSummaryProvider("local-ollama", { vertexGemini, localOllama }));
      expect((await call()).json).toHaveBeenCalledWith(summary);
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ done: true, message: { content: '{"overview":"private invalid output"}' } })));
      expect((await call()).status).toHaveBeenCalledWith(502);
      fetchMock.mockRejectedValue(new Error("private Ollama failure"));
      expect((await call()).status).toHaveBeenCalledWith(502);
      expect(vertexGemini).not.toHaveBeenCalled();
      expect(JSON.stringify(logError.mock.calls)).not.toContain("private");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("rejects oversized model text", async () => {
    generate.mockResolvedValue(JSON.stringify({ ...summary, overview: "a".repeat(4001) }));
    expect((await call()).status).toHaveBeenCalledWith(502);
  });

  async function expectBadRequest(input: ReportSummaryInput) {
    getProvider.mockClear();
    generate.mockClear();
    const response = await call({ input });
    expect(response.status).toHaveBeenCalledWith(400);
    expect(getProvider).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  }
  it.each([-1, 11])("rejects out-of-range state score %s", async (score) => {
    await expectBadRequest(withDayChange("target", (day) => ({ ...day, concentrationScore: score })));
  });
  it("rejects negative stay time and a mismatched calendar span", async () => {
    await expectBadRequest(withDayChange("target", (day) => ({ ...day, stayMinutes: -1 })));
    const input = inputFixture();
    await expectBadRequest({ ...input, target: { ...input.target, period: { ...input.target.period, startDate: "2026-08-01" } } });
  });

  it("accepts 30-day target and comparison periods", async () => {
    generate.mockResolvedValue(JSON.stringify({ ...summary, daily: [] }));
    expect((await call({ input: periodFixture(30) })).status).toHaveBeenCalledWith(200);
  });

  it.each(["target", "comparison"] as const)("rejects %s period longer than 30 days", async (key) => {
    const input = inputFixture();
    await expectBadRequest({ ...input, [key]: periodFixture(31)[key] });
  });

  it.each(["target", "comparison"] as const)("rejects %s.days longer than 30 entries", async (key) => {
    const input = inputFixture();
    const extended = periodFixture(31)[key];
    await expectBadRequest({
      ...input,
      [key]: { ...extended, period: { ...extended.period, days: 30 } },
    });
  });

  it.each(["target", "comparison"] as const)("requires %s period day count to match its array", async (key) => {
    const input = inputFixture();
    await expectBadRequest({ ...input, [key]: { ...input[key], period: { ...input[key].period, days: 6 } } });
  });

  it.each(["target", "comparison"] as const)("bounds %s workText and noteText at 4000 characters", async (key) => {
    for (const field of ["workText", "noteText"] as const) {
      expect((await call({ input: withDayChange(key, (day) => ({ ...day, [field]: "a".repeat(4000) })) })).status)
        .toHaveBeenCalledWith(200);
      await expectBadRequest(withDayChange(key, (day) => ({ ...day, [field]: "a".repeat(4001) })));
      expect((await call({ input: withDayChange(key, (day) => ({ ...day, [field]: "" })) })).status)
        .toHaveBeenCalledWith(200);
    }
  });

  it.each(["target", "comparison"] as const)("bounds %s day library names and count", async (key) => {
    expect((await call({ input: withDayChange(key, (day) => ({ ...day, libraries: ["a".repeat(200)] })) })).status)
      .toHaveBeenCalledWith(200);
    await expectBadRequest(withDayChange(key, (day) => ({ ...day, libraries: ["a".repeat(201)] })));
    await expectBadRequest(withDayChange(key, (day) => ({ ...day, libraries: Array(21).fill("図書館") })));
  });

  it("bounds library names, IDs and total count", async () => {
    const input = inputFixture();
    const library = input.libraries[0]!;
    for (const field of ["libraryName", "libraryId"] as const) {
      expect((await call({ input: { ...input, libraries: [{ ...library, [field]: "a".repeat(200) }] } })).status)
        .toHaveBeenCalledWith(200);
      await expectBadRequest({ ...input, libraries: [{ ...library, [field]: "a".repeat(201) }] });
    }
    await expectBadRequest({ ...input, libraries: Array(101).fill(library) });
  });
});

describe("request validation", () => {
  it.each([
    ["target", null], ["comparison", []], ["comparisons", {}], ["libraries", {}],
    ["additionalContext", []], ["additionalContext", { uid: "private" }],
  ])("rejects malformed %s", (key, value) => {
    expect(() => parseReportSummaryRequest({ input: { ...inputFixture(), [key]: value } })).toThrow();
  });
  it.each(["target", "comparison"] as const)("validates nested fields in %s", (key) => {
    const input = inputFixture();
    const malformed = [
      { ...input[key], period: { ...input[key].period, days: "7" } },
      { ...input[key], period: { ...input[key].period, startDate: "2026-02-30" } },
      { ...input[key], metrics: { ...input[key].metrics, workDays: null } },
      { ...input[key], metrics: { ...input[key].metrics, fatigueScore: Infinity } },
      ...[{ date: 7 }, { date: "2027-01-01" }, { workText: null }, { stayMinutes: "120" }, { libraries: [1] }, { uid: "private" }]
        .map((fields) => ({ ...input[key], days: [{ ...input[key].days[0], ...fields }] })),
      { ...input[key], days: [input[key].days[0], input[key].days[0]] },
    ];
    for (const value of malformed) {
      expect(() => parseReportSummaryRequest({ input: { ...input, [key]: value } })).toThrow();
    }
  });
  it("validates comparison values and library metrics", () => {
    const input = inputFixture();
    expect(() => parseReportSummaryRequest({ input: { ...input, comparisons: { ...input.comparisons, workDays: { difference: "1", assessment: "improved" } } } })).toThrow();
    expect(() => parseReportSummaryRequest({ input: { ...input, libraries: [{ ...input.libraries[0], libraryName: 1 }] } })).toThrow();
  });
});
