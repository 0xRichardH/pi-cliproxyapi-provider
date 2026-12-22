import type { CpaModel, CpaModelLimits, CpaModelLimitsById } from "./cpa.ts";
import { findMetadataMatch, type MetadataMatchMethod } from "./matching.ts";
import { codexContextWindow, getModelApiOverride, isGpt6Model, type ModelApiContext } from "./model-api.ts";
import { getModelCapabilityOverrides } from "./model-capabilities.ts";
import type { Gpt56ContextWindowMode } from "./settings.ts";
import type {
  InputModality,
  ModelsDevCatalog,
  ModelsDevMetadata,
  ProviderModelConfigLike,
  ProviderModelOverrides,
} from "./types.ts";

export const PI_MODEL_DEFAULTS = {
  reasoning: false,
  input: ["text"] as InputModality[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 16384,
};

export interface BuildProviderModelsStats {
  total: number;
  enriched: number;
  unmatched: number;
  matchMethods: Record<MetadataMatchMethod, number>;
  unmatchedModelIds: string[];
}

export interface BuildProviderModelsResult {
  models: ProviderModelConfigLike[];
  stats: BuildProviderModelsStats;
}

function inputFromMetadata(metadata: ModelsDevMetadata, cpaModel: CpaModel): InputModality[] {
  const input = metadata.modalities?.input ?? cpaModel.input_modalities ?? [];
  return input.includes("image") ? ["text", "image"] : ["text"];
}

function costFromMetadata(metadata: ModelsDevMetadata): ProviderModelConfigLike["cost"] {
  const tiers = metadata.cost?.tiers?.flatMap((tier) => {
    const threshold = tier.tier?.size;
    if (tier.tier?.type !== "context" || typeof threshold !== "number") return [];
    return [{
      inputTokensAbove: threshold,
      input: tier.input ?? 0,
      output: tier.output ?? 0,
      cacheRead: tier.cache_read ?? 0,
      cacheWrite: tier.cache_write ?? 0,
    }];
  });

  return {
    input: metadata.cost?.input ?? 0,
    output: metadata.cost?.output ?? 0,
    cacheRead: metadata.cost?.cache_read ?? 0,
    cacheWrite: metadata.cost?.cache_write ?? 0,
    ...(tiers && tiers.length > 0 ? { tiers } : {}),
  };
}

function contextWindowForModel(
  context: ModelApiContext,
  metadataContextWindow: number | undefined,
  mode: Gpt56ContextWindowMode,
  routeWindow?: number,
): number {
  const cap = codexContextWindow(context);
  if (routeWindow !== undefined) {
    return mode === "canonical" && cap !== undefined ? Math.min(cap, routeWindow) : routeWindow;
  }
  const canonical = cap ?? (isGpt6Model(context) ? 272000 : undefined);
  if (canonical === undefined) return metadataContextWindow ?? PI_MODEL_DEFAULTS.contextWindow;
  if (mode === "full") return metadataContextWindow ?? canonical;
  return canonical;
}

function modelFromMetadata(
  cpaModel: CpaModel,
  metadata: ModelsDevMetadata,
  catalog: ModelsDevCatalog,
  gpt56ContextWindow: Gpt56ContextWindowMode,
  limits?: CpaModelLimits,
): ProviderModelConfigLike {
  const capabilityContext = {
    availableModelId: cpaModel.id,
    metadataModelId: metadata.id,
    metadata,
    catalog,
    cpaModel,
  };
  const capabilityOverrides = getModelCapabilityOverrides(capabilityContext);
  const api = getModelApiOverride(capabilityContext);

  return {
    id: cpaModel.id,
    name: metadata.name ?? cpaModel.id,
    reasoning: capabilityOverrides.reasoning ?? metadata.reasoning ?? PI_MODEL_DEFAULTS.reasoning,
    ...(api ? { api } : {}),
    ...(capabilityOverrides.thinkingLevelMap
      ? { thinkingLevelMap: capabilityOverrides.thinkingLevelMap }
      : {}),
    input: limits?.input ?? inputFromMetadata(metadata, cpaModel),
    cost: costFromMetadata(metadata),
    contextWindow: contextWindowForModel(capabilityContext, metadata.limit?.context ?? cpaModel.context_window, gpt56ContextWindow, limits?.contextWindow),
    maxTokens: limits?.maxTokens ?? metadata.limit?.output ?? cpaModel.max_tokens ?? PI_MODEL_DEFAULTS.maxTokens,
  };
}

function cloneModelDefaults(): typeof PI_MODEL_DEFAULTS {
  return {
    ...PI_MODEL_DEFAULTS,
    input: [...PI_MODEL_DEFAULTS.input],
    cost: { ...PI_MODEL_DEFAULTS.cost },
  };
}

function defaultModel(
  cpaModel: CpaModel,
  gpt56ContextWindow: Gpt56ContextWindowMode,
  limits?: CpaModelLimits,
): ProviderModelConfigLike {
  const modelContext = { availableModelId: cpaModel.id, cpaModel };
  const capabilityOverrides = getModelCapabilityOverrides(modelContext);
  const api = getModelApiOverride(modelContext);

  return {
    id: cpaModel.id,
    name: cpaModel.id,
    ...cloneModelDefaults(),
    ...capabilityOverrides,
    ...(api ? { api } : {}),
    input: limits?.input ?? (cpaModel.input_modalities?.includes("image") ? ["text", "image"] : ["text"]),
    maxTokens: limits?.maxTokens ?? cpaModel.max_tokens ?? PI_MODEL_DEFAULTS.maxTokens,
    contextWindow: contextWindowForModel(modelContext, cpaModel.context_window, gpt56ContextWindow, limits?.contextWindow),
  };
}

function emptyMatchMethods(): Record<MetadataMatchMethod, number> {
  return {
    alias: 0,
    exact: 0,
    "owner-prefix": 0,
    "owner-hint": 0,
    suffix: 0,
    "normalized-suffix": 0,
    "provider-fallback": 0,
  };
}

function applyModelOverride(
  model: ProviderModelConfigLike,
  overrides: ProviderModelOverrides,
): ProviderModelConfigLike {
  const override = overrides[model.id];
  if (!override) return model;
  return {
    ...model,
    ...(override.reasoning !== undefined ? { reasoning: override.reasoning } : {}),
    ...(override.contextWindow !== undefined ? { contextWindow: override.contextWindow } : {}),
    ...(override.maxTokens !== undefined ? { maxTokens: override.maxTokens } : {}),
  };
}

export function buildUnavailableProviderModels(id = "login-required"): ProviderModelConfigLike[] {
  return [{ id, name: id, ...cloneModelDefaults() }];
}

export function buildProviderModels(
  cpaModels: CpaModel[],
  catalog: ModelsDevCatalog,
  aliases: Record<string, string>,
  gpt56ContextWindow: Gpt56ContextWindowMode = "canonical",
  overrides: ProviderModelOverrides = {},
  metadataFallbackProvider: string | null = "openrouter",
  proxyLimits: CpaModelLimitsById = {},
): BuildProviderModelsResult {
  const matchMethods = emptyMatchMethods();
  const unmatchedModelIds: string[] = [];
  let enriched = 0;

  const models = cpaModels.map((cpaModel) => {
    const match = findMetadataMatch(cpaModel, catalog, aliases, metadataFallbackProvider);
    if (match) {
      enriched += 1;
      matchMethods[match.method] += 1;
    } else {
      unmatchedModelIds.push(cpaModel.id);
    }
    const limits = Object.hasOwn(proxyLimits, cpaModel.id) ? proxyLimits[cpaModel.id] : undefined;
    const model = match
      ? modelFromMetadata(cpaModel, match.metadata, catalog, gpt56ContextWindow, limits)
      : defaultModel(cpaModel, gpt56ContextWindow, limits);
    return applyModelOverride(model, overrides);
  });

  return {
    models,
    stats: {
      total: cpaModels.length,
      enriched,
      unmatched: unmatchedModelIds.length,
      matchMethods,
      unmatchedModelIds,
    },
  };
}
