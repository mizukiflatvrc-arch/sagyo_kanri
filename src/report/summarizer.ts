import type {
  DailyReportData,
  ReportData,
  ReportDailySummary,
  ReportSummary,
  ReportSummaryDayInput,
  ReportSummaryInput,
  ReportSummaryServiceInfo,
} from "./types";

export interface ReportSummarizer {
  summarize(input: ReportSummaryInput): Promise<ReportSummary>;
}

export class ReportSummaryError extends Error {
  override readonly name = "ReportSummaryError";
}

function dayInput(day: DailyReportData): ReportSummaryDayInput {
  return {
    date: day.date,
    libraries: day.libraryNames,
    stayMinutes: day.stayMinutes,
    concentrationScore: day.concentrationScore,
    anxietyScore: day.anxietyScore,
    fatigueScore: day.fatigueScore,
    selfCriticismScore: day.selfCriticismScore,
    workText: day.workText,
    noteText: day.noteText,
  };
}

export function createReportSummaryInput(
  report: ReportData,
  includeLibraryComparison: boolean,
): ReportSummaryInput {
  return {
    target: {
      period: report.periods.target,
      metrics: report.targetMetrics,
      days: report.targetDays.map(dayInput),
    },
    comparison: {
      period: report.periods.comparison,
      metrics: report.comparisonMetrics,
      days: report.comparisonDays.map(dayInput),
    },
    comparisons: report.comparisons,
    libraries: includeLibraryComparison ? report.libraries : [],
    additionalContext: {},
  };
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null;
}

function dailySummary(value: unknown): ReportDailySummary | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const date = stringValue(record.date);
  const workSummary = stringValue(record.workSummary);
  const noteSummary = stringValue(record.noteSummary);
  if (date === null || workSummary === null || noteSummary === null) return null;
  return { date, workSummary, noteSummary };
}

export function parseReportSummary(value: unknown): ReportSummary {
  const candidate =
    typeof value === "object" && value !== null && "summary" in value
      ? (value as { summary: unknown }).summary
      : value;
  if (typeof candidate !== "object" || candidate === null) {
    throw new ReportSummaryError("要約レスポンスの形式が正しくありません。");
  }

  const record = candidate as Record<string, unknown>;
  const workSummary = stringValue(record.workSummary);
  const noteSummary = stringValue(record.noteSummary);
  const overview = stringValue(record.overview);
  const daily = Array.isArray(record.daily)
    ? record.daily.map(dailySummary)
    : null;
  if (
    workSummary === null ||
    noteSummary === null ||
    overview === null ||
    daily === null ||
    daily.some((item) => item === null)
  ) {
    throw new ReportSummaryError("要約レスポンスの形式が正しくありません。");
  }

  return {
    daily: daily as ReportDailySummary[],
    workSummary,
    noteSummary,
    overview,
  };
}

interface HttpReportSummarizerOptions {
  endpoint: string;
  accessToken?: string;
  consentId?: string;
  timeoutMilliseconds?: number;
}

/**
 * Provider-neutral HTTP adapter. The configured endpoint may be backed by
 * Gemini, a local model, or another provider without changing the report UI.
 */
export class HttpReportSummarizer implements ReportSummarizer {
  readonly #options: HttpReportSummarizerOptions;

  constructor(options: HttpReportSummarizerOptions) {
    this.#options = options;
  }

  async summarize(input: ReportSummaryInput): Promise<ReportSummary> {
    const controller = new AbortController();
    const timeout = window.setTimeout(
      () => controller.abort(),
      this.#options.timeoutMilliseconds ?? 30_000,
    );

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.#options.accessToken) {
        headers.Authorization = `Bearer ${this.#options.accessToken}`;
      }
      if (this.#options.consentId) {
        headers["X-Report-Summary-Consent"] = this.#options.consentId;
      }
      const response = await fetch(this.#options.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ input }),
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 503) throw new ReportSummaryError("AI要約は現在停止中、または利用できません。要約なしでPDFを生成できます。");
        if (response.status === 409) throw new ReportSummaryError("AIの送信先またはデータ取扱いが変更されました。要約なしで続けるか、生成をやり直して説明を確認してください。");
        throw new ReportSummaryError(`要約サービスがエラーを返しました（${response.status}）。`);
      }
      let value: unknown;
      try {
        value = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
        throw new ReportSummaryError("要約サービスからJSONを受信できませんでした。接続先の設定を確認してください。");
      }
      return parseReportSummary(value);
    } catch (error) {
      if (error instanceof ReportSummaryError) throw error;
      if (controller.signal.aborted) {
        throw new ReportSummaryError("要約サービスの応答が時間内に完了しませんでした。もう一度お試しください。");
      }
      throw new ReportSummaryError("要約サービスに接続できませんでした。ネットワークと接続先の設定を確認してください。");
    } finally {
      window.clearTimeout(timeout);
    }
  }
}

export function createConfiguredReportSummarizer(
  accessToken?: string,
  consentId?: string,
): ReportSummarizer | null {
  const endpoint = import.meta.env.VITE_REPORT_SUMMARIZER_ENDPOINT?.trim();
  if (!endpoint) return null;
  return new HttpReportSummarizer({
    endpoint,
    ...(accessToken ? { accessToken } : {}),
    ...(consentId ? { consentId } : {}),
  });
}

/** Fetch consent information without including any report data. AI OFF never calls this. */
export async function getReportSummaryServiceInfo(accessToken: string): Promise<ReportSummaryServiceInfo> {
  const endpoint = import.meta.env.VITE_REPORT_SUMMARIZER_ENDPOINT?.trim();
  if (!endpoint) throw new ReportSummaryError("要約サービスが設定されていません。");
  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error();
    const value: unknown = await response.json();
    if (typeof value !== "object" || value === null) throw new Error();
    const info = value as Partial<ReportSummaryServiceInfo>;
    const disclosure = info.disclosure;
    if (typeof info.enabled !== "boolean" || !disclosure ||
        typeof disclosure.id !== "string" || !disclosure.id ||
        typeof disclosure.providerName !== "string" || !disclosure.providerName ||
        typeof disclosure.dataHandling !== "string" || !disclosure.dataHandling) throw new Error();
    return { enabled: info.enabled, disclosure };
  } catch {
    throw new ReportSummaryError("AI要約の送信先と利用状況を確認できませんでした。");
  }
}
