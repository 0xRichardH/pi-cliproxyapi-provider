import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import type { ProviderConfig, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { CpaProviderConfig } from "./types.ts";
import type { ProviderModelConfigLike } from "./types.ts";

export interface ProviderRegistration {
  providerName: string;
  config: ProviderConfig;
}

/**
 * The base URL an `anthropic-messages` model must carry.
 *
 * Pi's Anthropic driver builds its endpoint as `<baseUrl>/v1/messages`, while
 * the provider base URL points at CLIProxyAPI's OpenAI-compatible root, which
 * conventionally ends in `/v1` (model discovery is `<baseUrl>/models`). Reusing
 * it verbatim would request `/v1/v1/messages` and get a 404, so Claude models
 * publish a model-level base URL with that one trailing `/v1` removed.
 */
export function anthropicBaseUrl(providerBaseUrl: string): string {
  return providerBaseUrl.replace(/\/+$/u, "").replace(/\/v1$/u, "");
}

function compatWithoutGrammarTools(
  compat: ProviderModelConfigLike["compat"],
): ProviderModelConfigLike["compat"] {
  if (!compat || !("supportsOpenAIGrammarTools" in compat)) return compat;
  const rest = { ...compat };
  delete rest.supportsOpenAIGrammarTools;
  return rest;
}

export function normalizeProviderModels(
  models: ProviderModelConfigLike[],
  providerBaseUrl?: string,
  grammarToolModels?: readonly string[],
): ProviderModelConfigLike[] {
  const grammarRoutes = new Set(grammarToolModels ?? []);
  return models.map((model) => ({
    ...model,
    // CLIProxyAPI accepts OpenAI-compatible function tools for both Chat
    // Completions and Responses models, but Pi's strict all-properties-required
    // rewrite destroys optional argument semantics for multi-mode extension
    // tools. Keep each model's API selection and disable only that rewrite.
    compat: {
      ...compatWithoutGrammarTools(model.compat),
      supportsStrictMode: false,
      // Anthropic Messages models use the same adaptive thinking path pi uses
      // for anthropic/* models, so effort rides on a top-level `output_config`.
      //
      // `supportsMidConvoEffort` is deliberately NOT set. It makes pi attach a
      // per-message `output_config` to synthesized system messages behind the
      // mid-conversation-output-config beta; CLIProxyAPI does not honor that
      // beta and rejects the request with
      // `messages.N.output_config: Extra inputs are not permitted`. Top-level
      // `output_config` is accepted, so adaptive thinking still works.
      ...(model.api === "anthropic-messages"
        ? { forceAdaptiveThinking: true }
        : {}),
      ...(model.api === "openai-responses" && grammarRoutes.has(model.id)
        ? { supportsOpenAIGrammarTools: true }
        : {}),
    },
    ...(providerBaseUrl && model.api === "anthropic-messages"
      ? { baseUrl: anthropicBaseUrl(providerBaseUrl) }
      : {}),
  }));
}

export function buildProviderRegistration(
  config: CpaProviderConfig,
  models: ProviderModelConfigLike[],
  refreshModels?: (context: RefreshModelsContext) => Promise<ProviderModelConfig[]>,
): ProviderRegistration {
  return {
    providerName: config.providerName,
    config: {
      name: `CLIProxyAPI (${config.providerName})`,
      baseUrl: config.baseUrl,
      api: "openai-completions",
      apiKey: config.authRequired ? config.apiKey ?? "$CLIPROXYAPI_API_KEY" : "cliproxyapi-no-auth",
      authHeader: config.authRequired && config.authHeader,
      headers: Object.keys(config.headers).length > 0 ? config.headers : undefined,
      models: normalizeProviderModels(models, config.baseUrl, config.grammarToolModels),
      refreshModels,
    },
  };
}
