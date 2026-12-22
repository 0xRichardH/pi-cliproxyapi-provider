import test from "node:test";
import assert from "node:assert/strict";
import { buildProviderModels } from "../src/provider.ts";
import { anthropicBaseUrl, buildProviderRegistration } from "../src/registration.ts";
import type { ProviderModelConfigLike } from "../src/types.ts";

test("uses environment API key placeholder when auth is required", () => {
  const registration = buildProviderRegistration({
    providerName: "cpa",
    baseUrl: "http://localhost:8317/v1",
    authRequired: true,
    authHeader: true,
    headers: { "User-Agent": "pi" },
    modelsDevEnabled: true,
    metadataFallbackProvider: "openrouter",
    modelAliases: {},
    modelOverrides: {},
  }, [{
    id: "openai/gpt-test",
    name: "GPT Test",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
    compat: { supportsDeveloperRole: true, supportsStrictMode: true },
  }]);

  assert.equal(registration.providerName, "cpa");
  assert.equal(registration.config.apiKey, "$CLIPROXYAPI_API_KEY");
  assert.equal(registration.config.authHeader, true);
  assert.deepEqual(registration.config.models?.[0]?.compat, {
    supportsDeveloperRole: true,
    supportsStrictMode: false,
  });
  assert.equal(registration.config.oauth, undefined);
});

test("disables strict mode without changing an explicit Responses API", () => {
  const registration = buildProviderRegistration({
    providerName: "cpa",
    baseUrl: "http://localhost:8317/v1",
    authRequired: false,
    authHeader: false,
    headers: {},
    modelsDevEnabled: true,
    metadataFallbackProvider: "openrouter",
    modelAliases: {},
    modelOverrides: {},
  }, [{
    id: "openai/gpt-responses-test",
    name: "GPT Responses Test",
    reasoning: true,
    api: "openai-responses",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
    compat: { supportsStrictMode: true },
  }]);

  assert.deepEqual(registration.config.models?.[0]?.compat, {
    supportsStrictMode: false,
  });
  assert.equal(registration.config.models?.[0]?.api, "openai-responses");
});

function registrationForModels(models: ProviderModelConfigLike[], grammarToolModels: readonly string[] = []) {
  return buildProviderRegistration({
    providerName: "cpa",
    baseUrl: "http://localhost:8317/v1",
    authRequired: false,
    authHeader: false,
    headers: {},
    modelsDevEnabled: true,
    metadataFallbackProvider: "openrouter",
    modelAliases: {},
    modelOverrides: {},
    grammarToolModels,
  }, models);
}

function plainModel(
  id: string,
  api?: ProviderModelConfigLike["api"],
  compat?: ProviderModelConfigLike["compat"],
): ProviderModelConfigLike {
  return {
    id,
    name: id,
    reasoning: false,
    ...(api ? { api } : {}),
    ...(compat ? { compat } : {}),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
  };
}

test("keeps function tools for Responses routes and metadata aliases by default", () => {
  const ids = ["gpt-5.3-codex", "openai/gpt-5.4-mini", "custom-luna", "gpt-6.2-sol", "gpt-6.3-astra"];
  const { models } = buildProviderModels(
    [...ids, "gpt-4o"].map((id) => ({ id })),
    { "openai/gpt-5.6-luna": { id: "openai/gpt-5.6-luna" } },
    { "custom-luna": "openai/gpt-5.6-luna" },
  );
  for (const model of models) {
    assert.equal(model.compat?.supportsOpenAIGrammarTools, undefined, model.id);
  }
  const registered = registrationForModels(models).config.models ?? [];
  for (const [index, id] of ids.entries()) {
    assert.equal(registered[index]?.api, "openai-responses", id);
    assert.equal(registered[index]?.compat?.supportsOpenAIGrammarTools, undefined, id);
    assert.equal(registered[index]?.compat?.supportsStrictMode, false, id);
  }
  assert.equal(registered[ids.length]?.id, "gpt-4o");
  assert.equal(registered[ids.length]?.api, undefined);
  assert.deepEqual(registered[ids.length]?.compat, { supportsStrictMode: false });
});

test("advertises grammar tools only for an exact opted-in Responses route id", () => {
  const { models } = buildProviderModels(
    ["gpt-6.3-astra", "gpt-6.2-sol", "custom-luna", "openai/gpt-5.4-mini"].map((id) => ({ id })),
    { "openai/gpt-5.6-luna": { id: "openai/gpt-5.6-luna" } },
    { "custom-luna": "openai/gpt-5.6-luna" },
  );
  const registered = registrationForModels(models, [
    "gpt-6.3-astra",
    "openai/gpt-5.6-luna",
    "gpt-6",
  ]).config.models ?? [];
  const byId = new Map(registered.map((model) => [model.id, model]));

  assert.equal(byId.get("gpt-6.3-astra")?.api, "openai-responses");
  assert.deepEqual(byId.get("gpt-6.3-astra")?.compat, {
    supportsOpenAIGrammarTools: true,
    supportsStrictMode: false,
  });
  assert.equal(byId.get("gpt-6.2-sol")?.api, "openai-responses");
  assert.equal(byId.get("gpt-6.2-sol")?.compat?.supportsOpenAIGrammarTools, undefined);
  assert.equal(byId.get("gpt-6.2-sol")?.compat?.supportsStrictMode, false);
  assert.equal(byId.get("custom-luna")?.api, "openai-responses");
  assert.equal(byId.get("custom-luna")?.compat?.supportsOpenAIGrammarTools, undefined);
  assert.equal(byId.get("openai/gpt-5.4-mini")?.compat?.supportsOpenAIGrammarTools, undefined);
});

test("does not advertise grammar tools for a listed route that is not Responses", () => {
  const registered = registrationForModels([
    plainModel("gpt-4o", undefined, { supportsOpenAIGrammarTools: true, supportsDeveloperRole: true }),
    plainModel("claude-opus-4-6", "anthropic-messages", { supportsOpenAIGrammarTools: true }),
    plainModel("gpt-6.3-astra", "openai-responses", { supportsDeveloperRole: true, supportsOpenAIGrammarTools: true }),
    plainModel("other-responses", "openai-responses", { supportsOpenAIGrammarTools: true }),
  ], ["gpt-4o", "claude-opus-4-6", "gpt-6.3-astra"]).config.models ?? [];

  assert.deepEqual(registered[0]?.compat, {
    supportsDeveloperRole: true,
    supportsStrictMode: false,
  });
  assert.equal(registered[0]?.api, undefined);
  assert.equal(registered[1]?.api, "anthropic-messages");
  assert.equal(registered[1]?.compat?.supportsOpenAIGrammarTools, undefined);
  assert.equal(registered[1]?.compat?.supportsStrictMode, false);
  assert.equal(registered[1]?.compat?.forceAdaptiveThinking, true);
  assert.deepEqual(registered[2]?.compat, {
    supportsDeveloperRole: true,
    supportsOpenAIGrammarTools: true,
    supportsStrictMode: false,
  });
  assert.equal(registered[3]?.compat?.supportsOpenAIGrammarTools, undefined);
  assert.equal(registered[3]?.compat?.supportsStrictMode, false);
});

function claudeModel(id: string, compat?: ProviderModelConfigLike["compat"]): ProviderModelConfigLike {
  return {
    id,
    name: id,
    reasoning: true,
    api: "anthropic-messages",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 64000,
    ...(compat ? { compat } : {}),
  };
}

test("adds the Anthropic adaptive thinking compat flag to models on the Anthropic Messages API", () => {
  const registration = registrationForModels([
    claudeModel("claude-opus-5"),
    claudeModel("0xdev/claude-sonnet-4-6"),
    { ...claudeModel("gemini-3-pro"), api: undefined },
    { ...claudeModel("aliased-model"), api: "anthropic-messages" },
  ]);

  const models = registration.config.models ?? [];
  assert.deepEqual(models[0]?.compat, {
    supportsStrictMode: false,
    forceAdaptiveThinking: true,
  });
  assert.deepEqual(models[1]?.compat, {
    supportsStrictMode: false,
    forceAdaptiveThinking: true,
  });
  assert.deepEqual(models[2]?.compat, { supportsStrictMode: false });
  assert.deepEqual(models[3]?.compat, {
    supportsStrictMode: false,
    forceAdaptiveThinking: true,
  });
  assert.equal(models[0]?.api, "anthropic-messages");
  // CLIProxyAPI rejects the per-message output_config this flag would produce.
  assert.equal((models[0]?.compat as Record<string, unknown>).supportsMidConvoEffort, undefined);
});

test("gives Anthropic Messages models a base URL without the OpenAI-compatible /v1 suffix", () => {
  const registration = registrationForModels([
    claudeModel("claude-opus-5"),
    { ...claudeModel("gemini-3-pro"), api: undefined },
    claudeModel("aliased-model"),
  ]);

  // Pi's Anthropic driver appends /v1/messages itself; reusing the provider
  // base URL verbatim would request /v1/v1/messages.
  assert.equal(registration.config.models?.[0]?.baseUrl, "http://localhost:8317");
  assert.equal(registration.config.models?.[1]?.baseUrl, undefined);
  assert.equal(registration.config.models?.[2]?.baseUrl, "http://localhost:8317");
  assert.equal(registration.config.baseUrl, "http://localhost:8317/v1");
});

test("strips exactly one trailing /v1 when deriving the Anthropic base URL", () => {
  assert.equal(anthropicBaseUrl("http://localhost:8317/v1"), "http://localhost:8317");
  assert.equal(anthropicBaseUrl("http://localhost:8317/v1/"), "http://localhost:8317");
  assert.equal(anthropicBaseUrl("https://cpa.example.com/proxy/v1"), "https://cpa.example.com/proxy");
  assert.equal(anthropicBaseUrl("https://cpa.example.com/v1/v1"), "https://cpa.example.com/v1");
  assert.equal(anthropicBaseUrl("https://cpa.example.com"), "https://cpa.example.com");
});

test("preserves a pre-existing per-model compat value on Claude models", () => {
  const registration = registrationForModels([
    claudeModel("claude-opus-4-6", { supportsLongCacheRetention: true, supportsStrictMode: true }),
  ]);

  assert.deepEqual(registration.config.models?.[0]?.compat, {
    supportsLongCacheRetention: true,
    supportsStrictMode: false,
    forceAdaptiveThinking: true,
  });
});

test("uses nonempty placeholder API key for no-auth mode", () => {
  const registration = buildProviderRegistration({
    providerName: "cpa",
    baseUrl: "http://localhost:8317/v1",
    authRequired: false,
    authHeader: false,
    headers: {},
    modelsDevEnabled: true,
    metadataFallbackProvider: "openrouter",
    modelAliases: {},
    modelOverrides: {},
  }, []);

  assert.equal(registration.config.apiKey, "cliproxyapi-no-auth");
  assert.equal(registration.config.authHeader, false);
});

test("forces Authorization header off when auth is disabled", () => {
  const registration = buildProviderRegistration({
    providerName: "cpa",
    baseUrl: "http://localhost:8317/v1",
    authRequired: false,
    authHeader: true,
    headers: {},
    modelsDevEnabled: true,
    metadataFallbackProvider: "openrouter",
    modelAliases: {},
    modelOverrides: {},
  }, []);

  assert.equal(registration.config.apiKey, "cliproxyapi-no-auth");
  assert.equal(registration.config.authHeader, false);
});
