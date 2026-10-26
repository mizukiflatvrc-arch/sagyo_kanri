import type { ReportSummaryInput } from "../../src/report/types";
import { REPORT_SUMMARY_SCHEMA, SUMMARY_INSTRUCTIONS } from "./reportSummaryContract";
import { ServerConfigurationError, type ReportSummaryProvider } from "./reportSummaryProvider";

export interface LocalOllamaConfiguration {
  baseUrl: string;
  model: string;
  authToken?: string;
}

export class LocalOllamaProvider implements ReportSummaryProvider {
  constructor(private readonly configuration: LocalOllamaConfiguration) {}

  async generate(input: ReportSummaryInput): Promise<string> {
    const config = this.configuration;
    let url: URL;
    try {
      url = new URL(config.baseUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
          url.search || url.hash || !config.model.trim()) throw new Error();
      // Plain HTTP is only suitable for a local runtime. Remote endpoints need TLS.
      if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error();
      url.pathname = `${url.pathname.replace(/\/$/, "")}/api/chat`;
    } catch {
      throw new ServerConfigurationError("Local Ollama requires a valid server URL and model (HTTPS for remote hosts)");
    }
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.authToken ? { Authorization: `Bearer ${config.authToken}` } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        model: config.model.trim(),
        stream: false,
        messages: [
          { role: "system", content: SUMMARY_INSTRUCTIONS },
          { role: "user", content: JSON.stringify(input) },
        ],
        format: REPORT_SUMMARY_SCHEMA,
        options: { temperature: 0, num_predict: 2048 },
      }),
    });
    if (!response.ok) throw new Error("Local Ollama request failed");
    const value: unknown = await response.json();
    if (typeof value !== "object" || value === null || !("done" in value) || value.done !== true ||
        !("message" in value) || typeof value.message !== "object" || value.message === null ||
        !("content" in value.message) || typeof value.message.content !== "string") {
      throw new Error("Invalid Local Ollama response");
    }
    // The common HTTP handler validates this untrusted JSON, including report dates.
    return value.message.content;
  }
}
