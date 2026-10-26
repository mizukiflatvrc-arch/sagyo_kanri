import { afterEach, describe, expect, it, vi } from "vitest";
import { createReportSummaryInput } from "../../src/report/summarizer";
import { calculateReportPeriods, createReportData } from "../../src/utils/report";
import { LocalOllamaProvider } from "../src/localOllamaProvider";
import { REPORT_SUMMARY_SCHEMA } from "../src/reportSummaryContract";
import { ServerConfigurationError } from "../src/reportSummaryProvider";
import { parseModelSummary } from "../src/reportSummary";

const input = createReportSummaryInput(createReportData([], calculateReportPeriods("2026-09-07", 7)!, new Map()), false);
const config = { baseUrl: "https://llm.example.test/private", model: "local-test", authToken: "private-token" };
const summary = { daily: [], workSummary: "記録なし", noteSummary: "記録なし", overview: "記録なし" };
afterEach(() => vi.unstubAllGlobals());

describe("LocalOllamaProvider (mock transport only)", () => {
  it("uses server URL, bearer auth, common instructions and schema", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(summary) } })));
    vi.stubGlobal("fetch", fetchMock);
    const result = await new LocalOllamaProvider(config).generate(input);
    expect(parseModelSummary(result, input)).toEqual(summary);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://llm.example.test/private/api/chat");
    expect(options).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer private-token" }, signal: expect.any(AbortSignal) });
    expect(JSON.parse(options.body)).toEqual({
      model: "local-test", stream: false, format: REPORT_SUMMARY_SCHEMA,
      messages: [{ role: "system", content: expect.stringContaining("数値は入力値のみ") }, { role: "user", content: JSON.stringify(input) }],
      options: { temperature: 0, num_predict: 2048 },
    });
    expect(JSON.stringify(options.body)).not.toContain("private-token");
  });
  it.each(["http://127.0.0.1:11434", "http://localhost:11434", "http://[::1]:11434"])("accepts loopback %s without auth", async (baseUrl) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ done: true, message: { content: "{}" } })));
    vi.stubGlobal("fetch", fetchMock);
    await new LocalOllamaProvider({ baseUrl, model: "test" }).generate(input);
    expect(fetchMock.mock.calls[0]?.[1].headers).toEqual({ "Content-Type": "application/json" });
  });
  it.each(["", "not-a-url", "file:///tmp/model", "https://user:secret@example.test", "http://remote.example.test", "https://example.test?secret=1"])("rejects invalid server URL %s before sending", async (baseUrl) => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    await expect(new LocalOllamaProvider({ ...config, baseUrl }).generate(input)).rejects.toBeInstanceOf(ServerConfigurationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([{}, { done: false, message: { content: "{}" } }, { done: true, message: { content: 1 } }])("rejects an invalid envelope", async (body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body))));
    await expect(new LocalOllamaProvider(config).generate(input)).rejects.toThrow("Invalid Local Ollama response");
  });
  it("rejects invalid model JSON through the common validator", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ done: true, message: { content: "not JSON" } }))));
    const text = await new LocalOllamaProvider(config).generate(input);
    expect(() => parseModelSummary(text, input)).toThrow();
  });
  it.each([new Error("private network error"), new DOMException("timeout", "TimeoutError")])("propagates connection failure without retries or another destination", async (error) => {
    const fetchMock = vi.fn().mockRejectedValue(error); vi.stubGlobal("fetch", fetchMock);
    await expect(new LocalOllamaProvider(config).generate(input)).rejects.toThrow(error);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it("rejects HTTP failure without exposing response content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("sensitive", { status: 500 })));
    await expect(new LocalOllamaProvider(config).generate(input)).rejects.toThrow("Local Ollama request failed");
  });
});
