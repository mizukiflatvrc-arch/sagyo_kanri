import { defineString } from "firebase-functions/params";
import { createHash } from "node:crypto";
import type { ReportSummaryDisclosure } from "../../src/report/types";
import { ServerConfigurationError } from "./reportSummaryProvider";
import type { ReportSummaryProvider } from "./reportSummaryProvider";
import { createReportSummaryProvider } from "./reportSummaryProviderFactory";

const summarizerProvider = defineString("REPORT_SUMMARIZER_PROVIDER", { default: "vertex-gemini" });
const geminiModel = defineString("GEMINI_MODEL", { default: "gemini-3.5-flash" });
const vertexLocation = defineString("VERTEX_LOCATION", { default: "global" });
const vertexProject = defineString("VERTEX_PROJECT_ID", { default: "" });
const ollamaBaseUrl = defineString("OLLAMA_BASE_URL", { default: "" });
const ollamaModel = defineString("OLLAMA_MODEL", { default: "" });
// Required for local hosting: operators must describe their actual retention policy.
const ollamaDataHandling = defineString("OLLAMA_DATA_HANDLING", { default: "" });

export function configuredReportSummaryDisclosure(runtimeProject?: string): ReportSummaryDisclosure {
  const provider = summarizerProvider.value();
  let providerName: string;
  let dataHandling: string;
  switch (provider) {
    case "vertex-gemini":
      providerName = "Google Cloud Vertex AI（Google提供のGemini）";
      dataHandling = "Google Cloudの規約では、事前の許可・指示なしにデータをモデルの学習・調整に使用しません。ただし、不正利用監視などでデータが保持される場合があり、一切保持されないという意味ではありません。処理場所はサーバーの設定によります。";
      break;
    case "local-ollama":
      providerName = "hibi運営者の自宅サーバー（Ollama）";
      dataHandling = ollamaDataHandling.value().trim();
      if (!dataHandling) throw new ServerConfigurationError("OLLAMA_DATA_HANDLING is required");
      break;
    default:
      throw new ServerConfigurationError("Unsupported REPORT_SUMMARIZER_PROVIDER");
  }
  // Also invalidate consent on destination/model changes without exposing their values.
  const destination = provider === "vertex-gemini"
    ? [vertexProject.value().trim() || runtimeProject || "", vertexLocation.value(), geminiModel.value()]
    : [ollamaBaseUrl.value(), ollamaModel.value()];
  const id = createHash("sha256").update(JSON.stringify(["report-summary-consent-v1", provider, providerName, dataHandling, destination])).digest("hex");
  return { id, providerName, dataHandling };
}

export function createConfiguredReportSummaryProvider(project: string | undefined): ReportSummaryProvider {
  return createReportSummaryProvider(summarizerProvider.value(), {
    vertexGemini: () => ({
      project: vertexProject.value().trim() || project,
      model: geminiModel.value(),
      location: vertexLocation.value(),
    }),
    localOllama: () => ({
      baseUrl: ollamaBaseUrl.value(),
      model: ollamaModel.value(),
      // Optional bearer token supplied through the server's secret environment.
      ...(process.env.OLLAMA_AUTH_TOKEN ? { authToken: process.env.OLLAMA_AUTH_TOKEN } : {}),
    }),
  });
}
