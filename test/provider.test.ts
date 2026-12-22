import test from "node:test";
import assert from "node:assert/strict";
import { buildProviderModels, PI_MODEL_DEFAULTS } from "../src/provider.ts";
import type { CpaModel } from "../src/cpa.ts";
import type { ModelsDevMetadata } from "../src/types.ts";

const cpaModels: CpaModel[] = [
  { id: "gpt-5.5", object: "model", owned_by: "openai", created: 1776902400 },
  { id: "claude-opus-4-6-thinking", object: "model", owned_by: "antigravity" },
  { id: "unknown-local", object: "model", owned_by: "feedmob-litellm" }
];

/** Every `claude*` id served by the live CLIProxyAPI catalog. */
export const CLAUDE_CATALOG_IDS = [
  "claude-3-5-haiku-20241022",
  "claude-3-7-sonnet-20250219",
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-haiku-4-5-20251001",
  "claude-opus-4-1-20250805",
  "claude-opus-4-20250514",
  "claude-opus-4-5-20251101",
  "claude-opus-4-6",
  "claude-opus-4-7",
  "claude-opus-4-8",
  "claude-opus-5",
  "claude-sonnet-4-20250514",
  "claude-sonnet-4-5-20250929",
  "claude-sonnet-4-6",
  "claude-sonnet-5",
];

const catalog = {
  "openai/gpt-5.5": {
    id: "openai/gpt-5.5",
    name: "GPT-5.5",
    reasoning: true,
    modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    limit: { context: 1050000, output: 128000 },
    cost: { input: 3, output: 18, cache_read: 0.3, cache_write: 3 }
  },
  "anthropic/claude-opus-4-6": {
    id: "anthropic/claude-opus-4-6",
    name: "Claude Opus 4.6",
    reasoning: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 1000000, output: 128000 },
    cost: { input: 5, output: 25 }
  }
};

test("enriches matched models but preserves CPA model IDs", () => {
  const result = buildProviderModels(cpaModels, catalog, {
    "claude-opus-4-6-thinking": "anthropic/claude-opus-4-6"
  });

  assert.equal(result.models[0].id, "gpt-5.5");
  assert.equal(result.models[0].name, "GPT-5.5");
  assert.deepEqual(result.models[0].input, ["text", "image"]);
  assert.equal(result.models[0].api, "openai-responses");
  assert.equal(result.models[0].contextWindow, 272000);
  assert.equal(result.models[1].id, "claude-opus-4-6-thinking");
  assert.equal(result.models[1].name, "Claude Opus 4.6");
  assert.equal(result.stats.enriched, 2);
});

test("uses explicit pi defaults for unmatched dynamic models", () => {
  const result = buildProviderModels([cpaModels[2]], catalog, {});

  assert.deepEqual(result.models[0], {
    id: "unknown-local",
    name: "unknown-local",
    ...PI_MODEL_DEFAULTS
  });
  assert.equal(result.stats.unmatched, 1);
});

test("does not share mutable default objects between fallback models", () => {
  const result = buildProviderModels([{ id: "a" }, { id: "b" }], {}, {});

  result.models[0].input.push("image");
  result.models[0].cost.input = 99;

  assert.deepEqual(result.models[1].input, ["text"]);
  assert.equal(result.models[1].cost.input, 0);
});

test("adds the full thinking map to every GPT-5.6 model family member", () => {
  const expectedThinkingLevelMap = {
    off: "none",
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  };
  const result = buildProviderModels([
    { id: "gpt-5.6-luna" },
    { id: "0xdev/gpt-5.6-sol" },
    { id: "gpt-5.6-terra" },
  ], catalog, {});

  for (const model of result.models) {
    assert.equal(model.reasoning, true);
    assert.deepEqual(model.thinkingLevelMap, expectedThinkingLevelMap);
  }
});

test("routes the Codex GPT families through the Responses API with their canonical context windows", () => {
  const entry = (id: string, context: number, output = 128000): ModelsDevMetadata => ({
    id: `openai/${id}`,
    name: id,
    reasoning: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context, output },
  });
  const familyIds = [
    "gpt-5.3-codex",
    "gpt-5.3-codex-spark",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.4-nano",
    "gpt-5.4-pro",
    "gpt-5.5",
    "gpt-5.5-pro",
    "gpt-5.6-cyber",
    "gpt-5.6-sol",
    "gpt-6-astra",
    "gpt-6.1-sol",
  ];
  const familyCatalog = Object.fromEntries([
    ["openai/gpt-5.3-codex", entry("gpt-5.3-codex", 400000)],
    ["openai/gpt-5.3-codex-spark", entry("gpt-5.3-codex-spark", 128000, 32000)],
    ["openai/gpt-5.4", entry("gpt-5.4", 1050000)],
    ["openai/gpt-5.4-mini", entry("gpt-5.4-mini", 400000)],
    ["openai/gpt-5.4-nano", entry("gpt-5.4-nano", 400000)],
    ["openai/gpt-5.4-pro", entry("gpt-5.4-pro", 1050000)],
    ["openai/gpt-5.5", entry("gpt-5.5", 1050000)],
    ["openai/gpt-5.5-pro", entry("gpt-5.5-pro", 1050000)],
    ["openai/gpt-5.6-sol", entry("gpt-5.6-sol", 1050000)],
    ["openai/gpt-6-astra", entry("gpt-6-astra", 1050000)],
    ["openai/gpt-6.1-sol", entry("gpt-6.1-sol", 1050000)],
  ]);
  const cpaModels = familyIds.map((id) => ({ id, owned_by: "openai" }));

  const result = buildProviderModels(cpaModels, familyCatalog, {});
  assert.deepEqual(
    result.models.map((model) => [model.id, model.api, model.contextWindow]),
    [
      ["gpt-5.3-codex", "openai-responses", 400000],
      ["gpt-5.3-codex-spark", "openai-responses", 128000],
      ["gpt-5.4", "openai-responses", 272000],
      ["gpt-5.4-mini", "openai-responses", 400000],
      ["gpt-5.4-nano", "openai-responses", 400000],
      ["gpt-5.4-pro", "openai-responses", 1050000],
      ["gpt-5.5", "openai-responses", 272000],
      ["gpt-5.5-pro", "openai-responses", 1050000],
      ["gpt-5.6-cyber", "openai-responses", 400000],
      ["gpt-5.6-sol", "openai-responses", 272000],
      ["gpt-6-astra", "openai-responses", 272000],
      ["gpt-6.1-sol", "openai-responses", 500000],
    ],
  );

  const full = buildProviderModels(cpaModels, familyCatalog, {}, "full");
  assert.deepEqual(
    full.models.map((model) => [model.id, model.contextWindow]),
    [
      ["gpt-5.3-codex", 400000],
      ["gpt-5.3-codex-spark", 128000],
      ["gpt-5.4", 1050000],
      ["gpt-5.4-mini", 400000],
      ["gpt-5.4-nano", 400000],
      ["gpt-5.4-pro", 1050000],
      ["gpt-5.5", 1050000],
      ["gpt-5.5-pro", 1050000],
      ["gpt-5.6-cyber", 400000],
      ["gpt-5.6-sol", 1050000],
      ["gpt-6-astra", 1050000],
      ["gpt-6.1-sol", 1050000],
    ],
  );

  const lookalikes = buildProviderModels([
    { id: "gpt-5.60" },
    { id: "gpt-5.4x" },
    { id: "chatgpt-5.5" },
    { id: "gemini-3-pro" },
  ], {}, {});
  assert.deepEqual(lookalikes.models.map((model) => model.api), [undefined, undefined, undefined, undefined]);

  assert.equal(result.models[0].thinkingLevelMap?.off, "none");
  assert.equal(result.models[1].thinkingLevelMap?.off, null);
  assert.equal(result.models[2].thinkingLevelMap?.max, null);
  assert.equal(result.models[5].thinkingLevelMap?.low, null);
  assert.equal(result.models[7].thinkingLevelMap?.off, null);
  assert.equal(result.models[10].thinkingLevelMap?.off, null);
});

test("routes GPT-6 Astra through the Responses API with its own thinking map", () => {
  const expectedThinkingLevelMap = {
    off: null,
    minimal: "low",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  };
  const result = buildProviderModels([
    { id: "gpt-6-astra", owned_by: "openai" },
    { id: "0xdev/gpt-6-astra" },
    { id: "gpt-6.1-nova" },
  ], {}, {});

  for (const model of result.models) {
    const expectedContextWindow = model.id === "gpt-6.1-nova" ? 500000 : 272000;
    assert.equal(model.api, "openai-responses", `${model.id} should use openai-responses`);
    assert.equal(model.reasoning, true, `${model.id} should support reasoning`);
    assert.deepEqual(model.thinkingLevelMap, expectedThinkingLevelMap, `${model.id} thinking map`);
    assert.equal(model.contextWindow, expectedContextWindow, `${model.id} should use the canonical Codex context window`);
  }
});

test("does not treat GPT-6 look-alikes as the GPT-6 family", () => {
  const result = buildProviderModels([
    { id: "gpt-60" },
    { id: "gpt-6x" },
    { id: "chatgpt-6-astra" },
  ], {}, {});

  for (const model of result.models) {
    assert.equal(model.api, undefined, `${model.id} should not carry an API override`);
    assert.equal(model.thinkingLevelMap, undefined, `${model.id} should not carry a thinking map`);
  }
});

test("keeps GPT-6 Astra on the canonical context window unless the setting opts in", () => {
  const astraCatalog = {
    "openai/gpt-6-astra": {
      id: "openai/gpt-6-astra",
      name: "GPT-6 Astra",
      reasoning: true,
      modalities: { input: ["text", "image"], output: ["text"] },
      limit: { context: 1050000, output: 128000 },
      cost: { input: 10, output: 50, cache_read: 1, cache_write: 12.5 },
    },
  };
  const cpaModel = { id: "gpt-6-astra", owned_by: "openai" };

  const canonical = buildProviderModels([cpaModel], astraCatalog, {});
  assert.equal(canonical.stats.enriched, 1);
  assert.equal(canonical.models[0].name, "GPT-6 Astra");
  assert.deepEqual(canonical.models[0].input, ["text", "image"]);
  assert.equal(canonical.models[0].contextWindow, 272000);
  assert.equal(canonical.models[0].maxTokens, 128000);
  assert.equal(canonical.models[0].api, "openai-responses");
  assert.equal(canonical.models[0].thinkingLevelMap?.off, null);
  assert.deepEqual(canonical.models[0].cost, { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 });

  const full = buildProviderModels([cpaModel], astraCatalog, {}, "full");
  assert.equal(full.models[0].contextWindow, 1050000);
});

test("routes every catalog Claude model through the Anthropic Messages API", () => {
  const result = buildProviderModels(CLAUDE_CATALOG_IDS.map((id) => ({ id })), {}, {});

  assert.equal(result.models.length, 16);
  for (const model of result.models) {
    assert.equal(model.api, "anthropic-messages", `${model.id} should use anthropic-messages`);
  }
});

test("leaves non-Claude, non-Codex-Responses models on the provider default API", () => {
  const result = buildProviderModels([
    { id: "gemini-3-pro" },
    { id: "gpt-5.2" },
    { id: "gpt-image-2" },
    { id: "codex-auto-review" },
    { id: "not-claude-opus" },
    { id: "claudette-1" },
  ], {}, {});

  for (const model of result.models) {
    assert.equal(model.api, undefined, `${model.id} should not carry an API override`);
  }
});

test("routes Claude through the Messages API from metadata ids and owner prefixes", () => {
  const result = buildProviderModels(
    [{ id: "claude-opus-4-6-thinking", owned_by: "antigravity" }, { id: "0xdev/claude-opus-5" }],
    catalog,
    { "claude-opus-4-6-thinking": "anthropic/claude-opus-4-6" },
  );

  // First model is enriched (modelFromMetadata), second falls back (defaultModel).
  assert.equal(result.stats.enriched, 1);
  assert.equal(result.models[0].api, "anthropic-messages");
  assert.equal(result.models[1].api, "anthropic-messages");
});

test("recognizes Claude through a canonical metadata alias", () => {
  const result = buildProviderModels(
    [{ id: "custom-opus" }],
    {
      "anthropic/claude-opus-5": {
        id: "anthropic/claude-opus-5",
        name: "Claude Opus 5",
        reasoning: true,
      },
    },
    { "custom-opus": "anthropic/claude-opus-5" },
  );

  assert.equal(result.models[0].api, "anthropic-messages");
});

test("uses provider pricing while keeping the canonical GPT-5.6 context window by default", () => {
  const providerCatalog = {
    "openai/gpt-5.6-sol": {
      id: "openai/gpt-5.6-sol",
      limit: { context: 1050000, output: 128000 },
      cost: {
        input: 5,
        output: 30,
        cache_read: 0.5,
        cache_write: 6.25,
        tiers: [{
          input: 10,
          output: 45,
          cache_read: 1,
          cache_write: 12.5,
          tier: { type: "context", size: 272000 },
        }],
      },
    },
    "routing-run/gpt-5.6-sol": {
      id: "routing-run/gpt-5.6-sol",
      limit: { context: 1000000, output: 128000 },
      cost: { input: 2.5, output: 15 },
    },
  };
  const result = buildProviderModels(
    [{ id: "gpt-5.6-sol", owned_by: "openai" }],
    providerCatalog,
    {},
  );

  assert.deepEqual(result.models[0].cost, {
    input: 5,
    output: 30,
    cacheRead: 0.5,
    cacheWrite: 6.25,
    tiers: [{ inputTokensAbove: 272000, input: 10, output: 45, cacheRead: 1, cacheWrite: 12.5 }],
  });
  assert.equal(result.models[0].contextWindow, 272000);
  assert.equal(result.models[0].maxTokens, 128000);
  assert.equal(result.stats.matchMethods["owner-prefix"], 1);
  assert.equal(result.stats.unmatched, 0);

  const full = buildProviderModels(
    [{ id: "gpt-5.6-sol", owned_by: "openai" }],
    providerCatalog,
    {},
    "full",
  );
  assert.equal(full.models[0].contextWindow, 1050000);
  assert.deepEqual(full.models[0].cost, result.models[0].cost);
});

test("recognizes GPT-5.6 through a canonical metadata alias", () => {
  const result = buildProviderModels(
    [{ id: "custom-luna" }],
    {
      "openai/gpt-5.6-luna": {
        id: "openai/gpt-5.6-luna",
        name: "GPT-5.6 Luna",
        reasoning: true,
      },
    },
    { "custom-luna": "openai/gpt-5.6-luna" },
  );

  assert.equal(result.models[0].reasoning, true);
  assert.equal(result.models[0].api, "openai-responses");
  assert.equal(result.models[0].thinkingLevelMap?.max, "max");
  assert.equal(result.models[0].contextWindow, 272000);
});

test("adds GPT-5.6 capabilities even when metadata is unavailable", () => {
  const result = buildProviderModels([{ id: "0xdev/gpt-5.6-luna" }], {}, {});

  assert.equal(result.models[0].reasoning, true);
  assert.equal(result.models[0].thinkingLevelMap?.off, "none");
  assert.equal(result.models[0].thinkingLevelMap?.max, "max");
  assert.equal(result.models[0].contextWindow, 272000);
});

test("applies bounded user overrides without changing forced model API selection", () => {
  const result = buildProviderModels(
    [{ id: "gpt-5.6-codex" }],
    {},
    {},
    "canonical",
    {
      "gpt-5.6-codex": {
        reasoning: false,
        contextWindow: 512000,
        maxTokens: 32768,
      },
    },
  );

  assert.equal(result.models[0].reasoning, false);
  assert.equal(result.models[0].contextWindow, 512000);
  assert.equal(result.models[0].maxTokens, 32768);
  assert.equal(result.models[0].api, "openai-responses");
  assert.equal(result.models[0].thinkingLevelMap?.max, "max");
});

test("canonical Codex windows cap route limits while full mode uses the route limit", () => {
  const routes = [{ id: "gpt-5.6-luna" }, { id: "gpt-5.5" }];
  const limits = { "gpt-5.6-luna": { contextWindow: 921000 }, "gpt-5.5": { contextWindow: 128000 } };
  const windows = (mode: "canonical" | "full") => buildProviderModels(routes, {}, {}, mode, {}, null, limits).models.map(m => m.contextWindow);
  assert.deepEqual(windows("canonical"), [272000, 128000]);
  assert.deepEqual(windows("full"), [921000, 128000]);
});

test("proxy limits win over generic fallbacks and overrides win over proxy limits", () => {
  const solCatalog = {
    "openai/gpt-6.2-sol": {
      id: "openai/gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      reasoning: true,
      modalities: { input: ["text", "image"], output: ["text"] },
      limit: { context: 1050000, output: 128000 },
    },
  };
  const cpaModels = [
    { id: "gpt-6.2-sol", owned_by: "openai" },
    { id: "gpt-6.3-astra", owned_by: "openai" },
    { id: "acme/unknown-local", owned_by: "acme" },
  ];
  const proxyLimits = {
    "gpt-6.2-sol": { contextWindow: 500000, maxTokens: 64000 },
    "gpt-6.3-astra": { contextWindow: 400000 },
    "acme/unknown-local": { contextWindow: 200000, maxTokens: 32000, input: ["text", "image"] as ["text", "image"] },
  };

  for (const mode of ["canonical", "full"] as const) {
    const result = buildProviderModels(cpaModels, solCatalog, {}, mode, {}, null, proxyLimits);
    const [sol, astra, local] = result.models;
    assert.equal(sol.contextWindow, 500000);
    assert.equal(sol.maxTokens, 64000);
    assert.deepEqual(sol.input, ["text", "image"]);
    assert.equal(astra.contextWindow, 400000);
    assert.equal(astra.maxTokens, PI_MODEL_DEFAULTS.maxTokens);
    assert.equal(local.contextWindow, 200000);
    assert.equal(local.maxTokens, 32000);
    assert.deepEqual(local.input, ["text", "image"]);
  }

  const withoutProxy = buildProviderModels(cpaModels, solCatalog, {}, "canonical", {}, null);
  assert.equal(withoutProxy.models[0].contextWindow, 272000);

  const overridden = buildProviderModels(
    cpaModels,
    solCatalog,
    {},
    "canonical",
    { "gpt-6.2-sol": { contextWindow: 256000, maxTokens: 16000 } },
    null,
    proxyLimits,
  );
  assert.equal(overridden.models[0].contextWindow, 256000);
  assert.equal(overridden.models[0].maxTokens, 16000);
});
