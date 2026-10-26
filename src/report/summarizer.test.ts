import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateReportPeriods, createReportData } from "../utils/report";
import type { ReportSessionRecord } from "./types";
import {
  createReportSummaryInput,
  HttpReportSummarizer,
  parseReportSummary,
  getReportSummaryServiceInfo,
} from "./summarizer";

function record(date: string, workText: string): ReportSessionRecord {
  return {
    libraryId: "central",
    enteredAt: new Date(`${date}T01:00:00.000Z`),
    exitedAt: new Date(`${date}T03:00:00.000Z`),
    stayMinutes: 120,
    concentrationScore: 7,
    anxietyScore: 3,
    fatigueScore: 5,
    selfCriticismScore: 2,
    actualTaskText: workText,
    note: `${workText}のメモ`,
  };
}

describe("createReportSummaryInput", () => {
  it("対象・比較期間の全日別データと任意の図書館集計を渡す", () => {
    const periods = calculateReportPeriods("2026-09-07", 7)!;
    const report = createReportData(
      [
        record("2026-09-06", "対象作業"),
        record("2026-08-30", "比較作業"),
      ],
      periods,
      new Map([["central", "中央図書館"]]),
    );

    const input = createReportSummaryInput(report, true);
    expect(input.target.days).toHaveLength(7);
    expect(input.comparison.days).toHaveLength(7);
    expect(input.target.days.find((day) => day.workText === "対象作業"))
      .toMatchObject({ libraries: ["中央図書館"], stayMinutes: 120 });
    expect(input.comparison.days.find((day) => day.workText === "比較作業"))
      .toBeDefined();
    expect(input.libraries).toHaveLength(1);
    expect(input.additionalContext).toEqual({});
  });

  it("図書館比較OFFなら図書館集計を入力から除外する", () => {
    const periods = calculateReportPeriods("2026-09-07", 7)!;
    const report = createReportData(
      [record("2026-09-06", "対象作業")],
      periods,
      new Map([["central", "中央図書館"]]),
    );
    expect(createReportSummaryInput(report, false).libraries).toEqual([]);
  });
});

describe("getReportSummaryServiceInfo", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("retrieves only public consent metadata with authentication and no record body", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const info = { enabled: true, disclosure: { id: "v1", providerName: "Test provider", dataHandling: "Test policy" } };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(info)));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getReportSummaryServiceInfo("token")).toEqual(info);
    expect(fetchMock).toHaveBeenCalledWith("/api/report-summary", expect.objectContaining({
      method: "GET", headers: { Authorization: "Bearer token" }, cache: "no-store",
    }));
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty("body");
  });
  it.each([{}, { enabled: true }, { enabled: "yes", disclosure: {} }, { enabled: true, disclosure: { id: "", providerName: "x", dataHandling: "x" } }])("rejects malformed disclosure without exposing server details", async (info) => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(info))));
    await expect(getReportSummaryServiceInfo("token")).rejects.toThrow("送信先と利用状況を確認できません");
  });
});

describe("HttpReportSummarizer", () => {
  const input = createReportSummaryInput(createReportData(
    [], calculateReportPeriods("2026-09-07", 7)!, new Map(),
  ), false);
  const summary = { daily: [], workSummary: "作業なし", noteSummary: "", overview: "記録なし" };
  afterEach(() => vi.unstubAllGlobals());

  it("Bearer認証でinputのみをPOSTし、正常レスポンスをparseする", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(summary)));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new HttpReportSummarizer({ endpoint: "/api/report-summary", accessToken: "id-token" });
    expect(await adapter.summarize(input)).toEqual(summary);
    expect(fetchMock).toHaveBeenCalledWith("/api/report-summary", expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer id-token" },
      body: JSON.stringify({ input }),
      credentials: "same-origin",
    }));
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(Object.keys(body)).toEqual(["input"]);
    expect(body).not.toHaveProperty("model");
    expect(body).not.toHaveProperty("instructions");
  });

  it.each([{}, { ...summary, daily: [{ date: "2026-09-06" }] }])("不正レスポンスを拒否する", async (value) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(value))));
    await expect(new HttpReportSummarizer({ endpoint: "/api/report-summary" }).summarize(input)).rejects.toThrow("形式");
  });

  it("HTTPエラーを拒否する", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 502 })));
    await expect(new HttpReportSummarizer({ endpoint: "/api/report-summary" }).summarize(input)).rejects.toThrow("502");
  });

  it("HTMLなどの非JSON応答では接続先設定の確認を案内する", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!doctype html><html></html>")));
    await expect(new HttpReportSummarizer({ endpoint: "/api/report-summary" }).summarize(input))
      .rejects.toThrow("接続先の設定を確認");
  });

  it("接続失敗の詳細を表示せず接続先の確認を案内する", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("private network details")));
    await expect(new HttpReportSummarizer({ endpoint: "/api/report-summary" }).summarize(input))
      .rejects.toThrow("要約サービスに接続できませんでした");
  });

  it("タイムアウト時は再試行を案内する", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    await expect(new HttpReportSummarizer({ endpoint: "/api/report-summary", timeoutMilliseconds: 1 }).summarize(input))
      .rejects.toThrow("応答が時間内に完了しませんでした");
  });
});

describe("parseReportSummary", () => {
  const valid = {
    daily: [
      {
        date: "2026-09-06",
        workSummary: "実装を進めた。",
        noteSummary: "比較的安定していた。",
      },
    ],
    workSummary: "期間中は実装を進めた。",
    noteSummary: "安定した日が多かった。",
    overview: "前期間より集中度が高かった。",
  };

  it("構造化されたレスポンスを検証する", () => {
    expect(parseReportSummary({ summary: valid })).toEqual(valid);
  });

  it.each([
    null,
    {},
    { ...valid, overview: 3 },
    { ...valid, daily: [{ date: "2026-09-06" }] },
  ])("不正な構造を拒否する", (value) => {
    expect(() => parseReportSummary(value)).toThrow("形式");
  });
});
