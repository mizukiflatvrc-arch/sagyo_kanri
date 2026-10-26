import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportSessionRecord } from "../report/types";

const mocks = vi.hoisted(() => ({
  getSessionsForReport: vi.fn(),
  createReportPdfBlob: vi.fn(),
  downloadPdfBlob: vi.fn(),
  reportPdfFilename: vi.fn(),
  getIdToken: vi.fn(),
}));

vi.mock("../contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { uid: "export-user", getIdToken: mocks.getIdToken },
  }),
}));

vi.mock("../contexts/DataContext", () => ({
  useData: () => ({
    libraryById: new Map([
      ["central", { id: "central", name: "中央図書館" }],
    ]),
  }),
}));

vi.mock("../services/sessions", () => ({
  getSessionsForReport: mocks.getSessionsForReport,
}));

vi.mock("../report/pdf", () => ({
  createReportPdfBlob: mocks.createReportPdfBlob,
  downloadPdfBlob: mocks.downloadPdfBlob,
  reportPdfFilename: mocks.reportPdfFilename,
}));

import { ExportPage } from "./ExportPage";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const SERVICE_INFO = { enabled: true, disclosure: { id: "consent-v1", providerName: "Test AI provider", dataHandling: "Test retention policy" } };

const RECORD: ReportSessionRecord = {
  libraryId: "central",
  enteredAt: new Date("2026-09-06T01:15:00.000Z"),
  exitedAt: new Date("2026-09-06T03:30:00.000Z"),
  stayMinutes: 135,
  concentrationScore: 7,
  anxietyScore: 4,
  fatigueScore: 6,
  selfCriticismScore: 3,
  actualTaskText: "レポートを実装した。",
  note: "安定していた。",
};

function buttonByText(container: HTMLElement, text: string) {
  const button = [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
}

async function click(container: HTMLElement, text: string) {
  await act(async () => {
    buttonByText(container, text).click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function generateWithoutLlm(container: HTMLElement) {
  await click(container, "PDF生成へ");
  await click(container, "この内容で生成");
}

function enableLlm(container: HTMLElement) {
  const llm = container.querySelector<HTMLInputElement>("#report-llm-summary");
  if (!llm) throw new Error("LLM switch not found");
  act(() => llm.click());
}

describe("ExportPage", () => {
  let root: Root;
  let container: HTMLDivElement;
  let originalClipboard: PropertyDescriptor | undefined;
  let originalCreateObjectUrl: typeof URL.createObjectURL | undefined;

  beforeEach(() => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-07T13:36:00.000Z"));
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.getSessionsForReport.mockResolvedValue([RECORD]);
    mocks.createReportPdfBlob.mockResolvedValue(
      new Blob(["pdf"], { type: "application/pdf" }),
    );
    mocks.reportPdfFilename.mockReturnValue(
      "hibi_report_2026-09-01_2026-09-07.pdf",
    );
    mocks.getIdToken.mockResolvedValue("token");
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    originalCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:report-preview");
    URL.revokeObjectURL = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<ExportPage />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (originalClipboard) {
      Object.defineProperty(navigator, "clipboard", originalClipboard);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
    if (originalCreateObjectUrl) URL.createObjectURL = originalCreateObjectUrl;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("診察向けの既定値を設定し、生成前に対象と比較期間を確認する", async () => {
    expect(container.querySelector<HTMLInputElement>("#report-target-date")?.value)
      .toBe("2026-09-07");
    expect(container.querySelector<HTMLInputElement>("#report-duration-days")?.value)
      .toBe("7");
    expect(container.querySelector<HTMLSelectElement>("#report-orientation")?.value)
      .toBe("landscape");
    expect(container.querySelector<HTMLInputElement>("#report-llm-summary")?.checked)
      .toBe(false);
    expect(container.textContent).toContain("OFFの場合、要約用データを外部AIへ送信しません");
    expect(container.querySelector<HTMLInputElement>("#report-library-comparison")?.checked)
      .toBe(false);
    expect(container.querySelector<HTMLInputElement>("#report-pdf-preview")?.checked)
      .toBe(false);

    await click(container, "PDF生成へ");

    expect(mocks.getSessionsForReport).not.toHaveBeenCalled();
    const dialog = container.querySelector(".report-confirmation-list");
    expect(dialog?.textContent).toContain("図書館作業レポート");
    expect(dialog?.textContent).toContain("2026/9/1〜2026/9/7");
    expect(dialog?.textContent).toContain("2026/8/25〜2026/8/31");
    expect(dialog?.textContent).toContain("A4横");
  });

  it("LLM OFFでは一度も要約を呼ばず、直接PDFを生成してMarkdownも維持する", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await generateWithoutLlm(container);

    expect(mocks.getSessionsForReport).toHaveBeenCalledOnce();
    const [, start, endExclusive] = mocks.getSessionsForReport.mock.calls[0]!;
    expect(start.toISOString()).toBe("2026-08-24T15:00:00.000Z");
    expect(endExclusive.toISOString()).toBe("2026-09-07T15:00:00.000Z");
    expect(mocks.getIdToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.createReportPdfBlob).toHaveBeenCalledOnce();
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({
      orientation: "landscape",
      includeLibraryComparison: false,
      summary: null,
    });
    expect(mocks.downloadPdfBlob).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("対象件数: 1件");
    expect(container.textContent).toContain("09/06");
  });

  it("0件でも期間内の全日をMarkdownへ残しPDFを生成する", async () => {
    mocks.getSessionsForReport.mockResolvedValueOnce([]);
    await generateWithoutLlm(container);

    expect(container.textContent).toContain("対象件数: 0件");
    expect(container.textContent).toContain("対象期間に記録はありません");
    expect(container.querySelector(".export-data-table--preview")).not.toBeNull();
    expect(container.textContent).toContain("---");
    expect(mocks.createReportPdfBlob).toHaveBeenCalledOnce();
  });

  it("LLM未設定時はOFFにして、通常PDFの確認へ進める", async () => {
    enableLlm(container);
    await click(container, "PDF生成へ");
    expect(container.textContent).toContain("要約サービスが設定されていません。");
    expect(container.textContent).toContain("AI要約をOFFにしました");
    await click(container, "この内容で生成");
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary: null });
  });

  it("認証付きHTTP要約の結果を既存PDFへ渡す", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const summary = {
      daily: [{ date: "2026-09-06", workSummary: "実装を進めた。", noteSummary: "安定していた。" }],
      workSummary: "レポート実装", noteSummary: "状態の記録", overview: "期間の振り返り",
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(SERVICE_INFO)))
      .mockResolvedValueOnce(new Response(JSON.stringify(summary)));
    vi.stubGlobal("fetch", fetchMock);
    enableLlm(container);
    await click(container, "PDF生成へ");
    expect(container.textContent).toContain("Test AI provider");
    expect(container.textContent).toContain("Test retention policy");
    expect(container.textContent).toContain("自由メモ");
    expect(mocks.getSessionsForReport).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "GET" });
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty("body");
    await click(container, "データ送信に同意して生成");
    expect(mocks.getIdToken).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith("/api/report-summary", expect.objectContaining({
      headers: { "Content-Type": "application/json", Authorization: "Bearer token", "X-Report-Summary-Consent": "consent-v1" },
    }));
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary });
    expect(mocks.downloadPdfBlob).toHaveBeenCalledOnce();
  });

  it("要約API失敗後も要約なしでPDF生成を続行できる", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(SERVICE_INFO)))
      .mockResolvedValueOnce(new Response("{}", { status: 502 })));
    enableLlm(container);
    await click(container, "PDF生成へ");
    await click(container, "データ送信に同意して生成");
    expect(container.textContent).toContain("LLM要約の生成に失敗しました");
    expect(container.textContent).toContain("502");
    expect(mocks.createReportPdfBlob).not.toHaveBeenCalled();
    await click(container, "要約なしで続ける");
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary: null });
  });

  it("プレビューONでは完成PDFを埋め込み、保存操作まで自動ダウンロードしない", async () => {
    act(() =>
      container.querySelector<HTMLInputElement>("#report-pdf-preview")?.click(),
    );
    await click(container, "PDF生成へ");
    await click(container, "この内容で生成");

    expect(container.querySelector<HTMLIFrameElement>("iframe")?.src)
      .toContain("blob:report-preview");
    expect(mocks.downloadPdfBlob).not.toHaveBeenCalled();

    await click(container, "PDFを保存");
    expect(mocks.downloadPdfBlob).toHaveBeenCalledOnce();
  });
  it("停止中はAIをOFFにして、LLMへのPOSTなしで通常PDFを生成する", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...SERVICE_INFO, enabled: false })));
    vi.stubGlobal("fetch", fetchMock);
    enableLlm(container);
    await click(container, "PDF生成へ");
    expect(container.textContent).toContain("AI要約は現在停止中");
    expect(container.querySelector<HTMLInputElement>("#report-llm-summary")?.checked).toBe(false);
    await click(container, "この内容で生成");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary: null });
  });
  it("AIの説明を確認してキャンセルした場合は記録も取得せずPOSTしない", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(SERVICE_INFO)));
    vi.stubGlobal("fetch", fetchMock);
    enableLlm(container);
    await click(container, "PDF生成へ");
    await click(container, "キャンセル");
    expect(mocks.getSessionsForReport).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.createReportPdfBlob).not.toHaveBeenCalled();
  });
  it.each([503, 409])("同意後の停止・送信先変更（%s）でも通常PDFへ進める", async (status) => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(SERVICE_INFO)))
      .mockResolvedValueOnce(new Response("{}", { status })));
    enableLlm(container);
    await click(container, "PDF生成へ");
    await click(container, "データ送信に同意して生成");
    expect(container.textContent).toContain(status === 503 ? "現在停止中" : "データ取扱いが変更");
    await click(container, "要約なしで続ける");
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary: null });
  });
  it("説明の取得に失敗した場合も、本文を送らず通常PDFへ進める", async () => {
    vi.stubEnv("VITE_REPORT_SUMMARIZER_ENDPOINT", "/api/report-summary");
    const fetchMock = vi.fn().mockRejectedValue(new Error("private transport error"));
    vi.stubGlobal("fetch", fetchMock);
    enableLlm(container);
    await click(container, "PDF生成へ");
    expect(container.textContent).toContain("送信先と利用状況を確認できません");
    expect(container.textContent).not.toContain("private transport error");
    await click(container, "この内容で生成");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.createReportPdfBlob.mock.calls[0]?.[1]).toMatchObject({ summary: null });
  });

  it("生成後も既存Markdownをコピーできる", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await generateWithoutLlm(container);
    await click(container, "Markdownをコピー");

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain("| 作業日 | 入室時刻 |");
    expect(container.textContent).toContain("Markdownをコピーしました");
  });
});
