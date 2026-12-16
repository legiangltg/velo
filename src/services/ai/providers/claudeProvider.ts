import Anthropic from "@anthropic-ai/sdk";
import type { AiProviderClient, AiCompletionRequest } from "../types";

let instance: Anthropic | null = null;
let cachedKey: string | null = null;

function getClient(apiKey: string, baseUrl?: string): Anthropic {
  const normalizedBase = baseUrl?.trim().replace(/\/+$/, "") || undefined;
  const cacheKey = `${apiKey}\0${normalizedBase ?? ""}`;
  if (!instance || cachedKey !== cacheKey) {
    instance = new Anthropic({
      apiKey,
      ...(normalizedBase ? { baseURL: normalizedBase } : {}),
      dangerouslyAllowBrowser: true,
    });
    cachedKey = cacheKey;
  }
  return instance;
}

export function createClaudeProvider(
  apiKey: string,
  model: string,
  baseUrl?: string,
): AiProviderClient {
  const client = getClient(apiKey, baseUrl);

  return {
    async complete(req: AiCompletionRequest): Promise<string> {
      const response = await client.messages.create({
        model,
        max_tokens: req.maxTokens ?? 1024,
        system: req.systemPrompt,
        messages: [{ role: "user", content: req.userContent }],
      });

      const textBlock = response.content.find((b) => b.type === "text");
      return textBlock?.text ?? "";
    },

    async testConnection(): Promise<boolean> {
      try {
        await client.messages.create({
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

export function clearClaudeProvider(): void {
  instance = null;
  cachedKey = null;
}
