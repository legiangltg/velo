import OpenAI from "openai";
import type { AiProviderClient, AiCompletionRequest } from "../types";

const DEFAULT_COPILOT_BASE_URL = "https://models.github.ai/inference";

let instance: OpenAI | null = null;
let cachedKey: string | null = null;

function getClient(apiKey: string, baseUrl?: string): OpenAI {
  const normalizedBase = baseUrl?.trim().replace(/\/+$/, "") || DEFAULT_COPILOT_BASE_URL;
  const cacheKey = `${apiKey}\0${normalizedBase}`;
  if (!instance || cachedKey !== cacheKey) {
    instance = new OpenAI({
      apiKey,
      baseURL: normalizedBase,
      defaultHeaders: { "X-GitHub-Api-Version": "2022-11-28" },
      dangerouslyAllowBrowser: true,
    });
    cachedKey = cacheKey;
  }
  return instance;
}

export function createCopilotProvider(
  apiKey: string,
  model: string,
  baseUrl?: string,
): AiProviderClient {
  const client = getClient(apiKey, baseUrl);

  return {
    async complete(req: AiCompletionRequest): Promise<string> {
      const response = await client.chat.completions.create({
        model,
        max_tokens: req.maxTokens ?? 1024,
        messages: [
          { role: "system", content: req.systemPrompt },
          { role: "user", content: req.userContent },
        ],
      });

      return response.choices[0]?.message?.content ?? "";
    },

    async testConnection(): Promise<boolean> {
      try {
        await client.chat.completions.create({
          model,
          max_tokens: 10,
          messages: [{ role: "user", content: "Say hi" }],
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function clearCopilotProvider(): void {
  instance = null;
  cachedKey = null;
}
