import { getSetting, getSecureSetting } from "@/services/db/settings";
import { AiError } from "./errors";
import type { AiProvider, AiProviderClient } from "./types";
import { BASE_URL_SETTINGS, DEFAULT_MODELS, MODEL_SETTINGS } from "./types";
import { createClaudeProvider, clearClaudeProvider } from "./providers/claudeProvider";
import { createOpenAIProvider, clearOpenAIProvider } from "./providers/openaiProvider";
import { createGeminiProvider, clearGeminiProvider } from "./providers/geminiProvider";
import { createOllamaProvider, clearOllamaProvider } from "./providers/ollamaProvider";
import { createCopilotProvider, clearCopilotProvider } from "./providers/copilotProvider";

export const API_KEY_SETTINGS: Record<AiProvider, string> = {
  claude: "claude_api_key",
  openai: "openai_api_key",
  gemini: "gemini_api_key",
  ollama: "ollama_api_key",
  copilot: "copilot_api_key",
};

let cachedProvider: { name: AiProvider; key: string; client: AiProviderClient } | null = null;

export async function getActiveProviderName(): Promise<AiProvider> {
  const setting = await getSetting("ai_provider");
  if (setting === "openai" || setting === "gemini" || setting === "ollama" || setting === "copilot") return setting;
  return "claude";
}

export async function getActiveProvider(): Promise<AiProviderClient> {
  const providerName = await getActiveProviderName();

  if (providerName === "ollama") {
    const serverUrl = (await getSetting("ollama_server_url"))?.trim() || "http://localhost:11434";
    const model = (await getSetting("ollama_model"))?.trim() || "llama3.2";
    const ollamaKey = (await getSecureSetting("ollama_api_key"))?.trim() || undefined;
    const cacheKey = `${serverUrl}|${model}|${ollamaKey ?? ""}`;

    if (cachedProvider && cachedProvider.name === "ollama" && cachedProvider.key === cacheKey) {
      return cachedProvider.client;
    }

    const client = ollamaKey
      ? createOllamaProvider(serverUrl, model, ollamaKey)
      : createOllamaProvider(serverUrl, model);
    cachedProvider = { name: "ollama", key: cacheKey, client };
    return client;
  }

  const keySetting = API_KEY_SETTINGS[providerName];
  const rawApiKey = (await getSecureSetting(keySetting))?.trim() || "";
  const baseUrl = (await getSetting(BASE_URL_SETTINGS[providerName]))?.trim() || undefined;

  if (!rawApiKey && !baseUrl) {
    throw new AiError("NOT_CONFIGURED", `${providerName} API key not configured`);
  }

  const apiKey = rawApiKey || "custom";
  const model = (await getSetting(MODEL_SETTINGS[providerName]))?.trim() || DEFAULT_MODELS[providerName];
  const cacheKey = `${apiKey}|${model}|${baseUrl ?? ""}`;

  if (cachedProvider && cachedProvider.name === providerName && cachedProvider.key === cacheKey) {
    return cachedProvider.client;
  }

  let client: AiProviderClient;
  switch (providerName) {
    case "claude":
      client = baseUrl
        ? createClaudeProvider(apiKey, model, baseUrl)
        : createClaudeProvider(apiKey, model);
      break;
    case "openai":
      client = baseUrl
        ? createOpenAIProvider(apiKey, model, baseUrl)
        : createOpenAIProvider(apiKey, model);
      break;
    case "gemini":
      client = baseUrl
        ? createGeminiProvider(apiKey, model, baseUrl)
        : createGeminiProvider(apiKey, model);
      break;
    case "copilot":
      client = baseUrl
        ? createCopilotProvider(apiKey, model, baseUrl)
        : createCopilotProvider(apiKey, model);
      break;
  }

  cachedProvider = { name: providerName, key: cacheKey, client };
  return client;
}

export async function isAiAvailable(): Promise<boolean> {
  try {
    const enabled = await getSetting("ai_enabled");
    if (enabled === "false") return false;
    const providerName = await getActiveProviderName();

    if (providerName === "ollama") {
      const serverUrl = await getSetting("ollama_server_url");
      return !!serverUrl?.trim();
    }

    const keySetting = API_KEY_SETTINGS[providerName];
    const key = await getSecureSetting(keySetting);
    if (key?.trim()) return true;
    const baseUrl = await getSetting(BASE_URL_SETTINGS[providerName]);
    return !!baseUrl?.trim();
  } catch {
    return false;
  }
}

export function clearProviderClients(): void {
  cachedProvider = null;
  clearClaudeProvider();
  clearOpenAIProvider();
  clearGeminiProvider();
  clearOllamaProvider();
  clearCopilotProvider();
}
