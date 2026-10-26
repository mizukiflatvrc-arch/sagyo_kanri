import { GoogleGenAI } from "@google/genai";
import type { ReportSummaryInput } from "../../src/report/types";
import { ServerConfigurationError, type ReportSummaryProvider } from "./reportSummaryProvider";

import { SUMMARY_INSTRUCTIONS, REPORT_SUMMARY_SCHEMA } from "./reportSummaryContract";
export { REPORT_SUMMARY_SCHEMA } from "./reportSummaryContract";

export interface VertexGeminiConfiguration {
  project: string | undefined;
  location: string;
  model: string;
}

export class VertexGeminiProvider implements ReportSummaryProvider {
  constructor(private readonly configuration: VertexGeminiConfiguration) {}

  async generate(input: ReportSummaryInput): Promise<string | undefined> {
    const config = this.configuration;
    if (!config.project?.trim() || !config.location.trim() || !config.model.trim()) {
      throw new ServerConfigurationError("Report summary requires a runtime Google Cloud project ID, GEMINI_MODEL and VERTEX_LOCATION");
    }
    const client = new GoogleGenAI({
      vertexai: true,
      project: config.project.trim(),
      location: config.location.trim(),
      // The Functions runtime service account (or local ADC) supplies credentials.
      httpOptions: { timeout: 25_000 },
    });
    const response = await client.models.generateContent({
      model: config.model.trim(),
      contents: JSON.stringify(input),
      config: {
        systemInstruction: SUMMARY_INSTRUCTIONS,
        responseMimeType: "application/json",
        responseJsonSchema: REPORT_SUMMARY_SCHEMA,
        maxOutputTokens: 2048,
      },
    });
    return response.text;
  }
}
