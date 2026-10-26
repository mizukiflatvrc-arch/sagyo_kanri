import { ServerConfigurationError, type ReportSummaryProvider } from "./reportSummaryProvider";
import { VertexGeminiProvider, type VertexGeminiConfiguration } from "./vertexGeminiProvider";
import { LocalOllamaProvider, type LocalOllamaConfiguration } from "./localOllamaProvider";

export function createReportSummaryProvider(
  providerName: string,
  configuration: {
    vertexGemini: () => VertexGeminiConfiguration;
    localOllama: () => LocalOllamaConfiguration;
  },
): ReportSummaryProvider {
  switch (providerName) {
    case "vertex-gemini":
      return new VertexGeminiProvider(configuration.vertexGemini());
    case "local-ollama":
      return new LocalOllamaProvider(configuration.localOllama());
    default:
      throw new ServerConfigurationError("Unsupported REPORT_SUMMARIZER_PROVIDER");
  }
}
