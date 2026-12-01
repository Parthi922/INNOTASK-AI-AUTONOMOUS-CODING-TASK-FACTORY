import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { getDb } from "../db.ts";

export { Type };

export type AIProviderName = "gemini" | "openai" | "anthropic";

export interface ProviderStatus {
  activeProvider: AIProviderName;
  activeModel: string;
  providers: {
    gemini: { configured: boolean; defaultModel: string };
    openai: { configured: boolean; defaultModel: string; baseUrl: string };
    anthropic: { configured: boolean; defaultModel: string };
  };
}

let preferredProvider: AIProviderName = "gemini";

export function setPreferredProvider(provider: AIProviderName): void {
  preferredProvider = provider;
}

export function getProviderStatus(): ProviderStatus {
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY");
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY);
  const anthropicConfigured = Boolean(process.env.ANTHROPIC_API_KEY);

  let active = preferredProvider;
  if (active === "openai" && !openaiConfigured && geminiConfigured) active = "gemini";
  if (active === "anthropic" && !anthropicConfigured && geminiConfigured) active = "gemini";

  const activeModel =
    active === "gemini"
      ? process.env.GEMINI_MODEL || "gemini-4-hydrogen"
      : active === "openai"
      ? process.env.OPENAI_MODEL || "gpt-4o-mini"
      : process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest";

  return {
    activeProvider: active,
    activeModel,
    providers: {
      gemini: { configured: geminiConfigured, defaultModel: process.env.GEMINI_MODEL || "gemini-4-hydrogen" },
      openai: {
        configured: openaiConfigured,
        defaultModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
        baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      },
      anthropic: { configured: anthropicConfigured, defaultModel: process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest" },
    },
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("GEMINI_API_KEY is not configured in server environment secrets.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function logModelUsage(entry: {
  provider: string;
  model: string;
  promptVersion: string;
  stage: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: "success" | "error";
  errorMessage?: string;
}): void {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO model_usage (provider, model, prompt_version, stage, input_tokens, output_tokens, latency_ms, status, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.provider,
      entry.model,
      entry.promptVersion,
      entry.stage,
      entry.inputTokens,
      entry.outputTokens,
      entry.latencyMs,
      entry.status,
      entry.errorMessage ?? null
    );
  } catch {
    // Do not crash pipeline on usage logging failure
  }
}

export async function generateStructuredJSON<T>(params: {
  stage: string;
  promptVersion: string;
  systemInstruction: string;
  prompt: string;
  schema: Schema;
  providerOverride?: AIProviderName;
}): Promise<T> {
  const status = getProviderStatus();
  const provider = params.providerOverride ?? status.activeProvider;
  const maxRetries = 3;

  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const started = Date.now();
    try {
      if (provider === "gemini") {
        const ai = getGeminiClient();
        const model = status.providers.gemini.defaultModel;
        const response = await ai.models.generateContent({
          model,
          contents: params.prompt,
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: "application/json",
            responseSchema: params.schema,
          },
        });
        const rawText = (response.text ?? "").trim();
        if (!rawText) {
          throw new Error("Gemini returned an empty response body.");
        }
        const parsed = JSON.parse(rawText) as T;
        const usage = response.usageMetadata;
        logModelUsage({
          provider: "gemini",
          model,
          promptVersion: params.promptVersion,
          stage: params.stage,
          inputTokens: usage?.promptTokenCount ?? Math.ceil(params.prompt.length / 4),
          outputTokens: usage?.candidatesTokenCount ?? Math.ceil(rawText.length / 4),
          latencyMs: Date.now() - started,
          status: "success",
        });
        return parsed;
      }

      if (provider === "openai") {
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) throw new Error("OPENAI_API_KEY is not configured.");
        const baseUrl = status.providers.openai.baseUrl.replace(/\/+$/, "");
        const model = status.providers.openai.defaultModel;
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: `${params.systemInstruction}\nReturn strictly valid JSON.` },
              { role: "user", content: params.prompt },
            ],
          }),
        });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`OpenAI API error (${res.status}): ${text}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const content = data.choices?.[0]?.message?.content?.trim() ?? "";
        const parsed = JSON.parse(content) as T;
        logModelUsage({
          provider: "openai",
          model,
          promptVersion: params.promptVersion,
          stage: params.stage,
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
          latencyMs: Date.now() - started,
          status: "success",
        });
        return parsed;
      }

      // Anthropic provider
      const anthropicKey = process.env.ANTHROPIC_API_KEY;
      if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY is not configured.");
      const model = status.providers.anthropic.defaultModel;
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 8192,
          system: `${params.systemInstruction}\nRespond ONLY with raw valid JSON matching the requested fields.`,
          messages: [{ role: "user", content: params.prompt }],
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Anthropic API error (${res.status}): ${text}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const raw = (data.content?.[0]?.text ?? "").trim();
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
      const parsed = JSON.parse(cleaned) as T;
      logModelUsage({
        provider: "anthropic",
        model,
        promptVersion: params.promptVersion,
        stage: params.stage,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
        latencyMs: Date.now() - started,
        status: "success",
      });
      return parsed;
    } catch (err) {
      lastError = err;
      logModelUsage({
        provider,
        model: status.activeModel,
        promptVersion: params.promptVersion,
        stage: params.stage,
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - started,
        status: "error",
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
