import { withNetworkTimeout } from "./network.ts";

export interface CpaClientModelCapabilities {
  supported_reasoning_levels?: string[];
  default_reasoning_level?: string;
  context_window?: number;
  max_tokens?: number;
  input_modalities?: string[];
}

export interface CpaModel extends CpaClientModelCapabilities {
  id: string;
  object?: string;
  owned_by?: string;
  created?: number;
}

export interface CpaModelsResponse {
  object?: string;
  data?: unknown[];
}

export interface CpaClientModelsResponse {
  models?: unknown[];
}

export function modelsEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/models`;
}

export function clientModelsEndpoint(baseUrl: string): string {
  return `${modelsEndpoint(baseUrl)}?client_version=pi`;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function normalizedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return trimmed === "" ? undefined : trimmed;
}

function parseStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const normalized = normalizedString(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function parseSupportedReasoningLevels(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const raw = typeof item === "string"
      ? item
      : item && typeof item === "object"
        ? (item as Record<string, unknown>).effort
        : undefined;
    const normalized = normalizedString(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function parseCapabilitiesRecord(record: Record<string, unknown>): CpaClientModelCapabilities {
  const supportedReasoningLevels = parseSupportedReasoningLevels(record.supported_reasoning_levels);
  const defaultReasoningLevel = normalizedString(record.default_reasoning_level);
  const contextWindow = positiveInteger(record.context_window) ?? positiveInteger(record.max_context_window);
  const maxTokens = positiveInteger(record.max_tokens);
  const inputModalities = parseStringList(record.input_modalities);

  return {
    ...(supportedReasoningLevels !== undefined ? { supported_reasoning_levels: supportedReasoningLevels } : {}),
    ...(defaultReasoningLevel !== undefined ? { default_reasoning_level: defaultReasoningLevel } : {}),
    ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    ...(inputModalities !== undefined ? { input_modalities: inputModalities } : {}),
  };
}

function parseCpaModelEntries(entries: unknown[]): CpaModel[] {
  const models = entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.trim() === "") return [];
    return [{
      id: record.id,
      object: typeof record.object === "string" ? record.object : undefined,
      owned_by: typeof record.owned_by === "string" ? record.owned_by : undefined,
      created: typeof record.created === "number" ? record.created : undefined,
      ...parseCapabilitiesRecord(record),
    }];
  });

  const unique = new Map<string, CpaModel>();
  for (const model of models) unique.set(model.id, model);
  return [...unique.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export function parseCpaModelsCache(payload: unknown): CpaModel[] {
  if (!Array.isArray(payload)) throw new Error("CPA model snapshot must be an array");
  const models = parseCpaModelEntries(payload);
  if (models.length !== payload.length) throw new Error("CPA model snapshot contains invalid entries");
  return models;
}

export function parseCpaModelsResponse(payload: unknown): CpaModel[] {
  const response = payload as CpaModelsResponse;
  if (!response || typeof response !== "object" || !Array.isArray(response.data)) {
    throw new Error("CPA /v1/models response must contain a data array");
  }
  return parseCpaModelEntries(response.data);
}

export function parseCpaClientModelsResponse(payload: unknown): Map<string, CpaClientModelCapabilities> {
  const response = payload as CpaClientModelsResponse;
  if (!response || typeof response !== "object" || !Array.isArray(response.models)) {
    throw new Error("CPA /v1/models?client_version=pi response must contain a models array");
  }
  const capabilities = new Map<string, CpaClientModelCapabilities>();
  for (const entry of response.models) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const rawId = typeof record.slug === "string" && record.slug.trim() !== ""
      ? record.slug
      : typeof record.id === "string" && record.id.trim() !== ""
        ? record.id
        : undefined;
    if (!rawId) continue;
    const parsed = parseCapabilitiesRecord(record);
    if (Object.keys(parsed).length > 0) capabilities.set(rawId.trim(), parsed);
  }
  return capabilities;
}

function mergeClientCapabilities(
  models: CpaModel[],
  capabilities: Map<string, CpaClientModelCapabilities>,
): CpaModel[] {
  if (capabilities.size === 0) return models;
  return models.map((model) => {
    const extra = capabilities.get(model.id);
    return extra ? { ...model, ...extra } : model;
  });
}

export async function fetchCpaModels(
  baseUrl: string,
  headers: Record<string, string> = {},
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<CpaModel[]> {
  return withNetworkTimeout(async (reqSignal) => {
    const requestHeaders = { Accept: "application/json", ...headers };
    const response = await fetch(modelsEndpoint(baseUrl), {
      headers: requestHeaders,
      signal: reqSignal,
    });
    if (!response.ok) {
      throw new Error(`CPA model discovery failed: HTTP ${response.status} ${response.statusText}`);
    }
    const models = parseCpaModelsResponse(await response.json());

    try {
      const clientResponse = await fetch(clientModelsEndpoint(baseUrl), {
        headers: requestHeaders,
        signal: reqSignal,
      });
      if (!clientResponse.ok) return models;
      const clientPayload = await clientResponse.json();
      if (!clientPayload || typeof clientPayload !== "object" || !Array.isArray((clientPayload as CpaClientModelsResponse).models)) {
        return models;
      }
      return mergeClientCapabilities(models, parseCpaClientModelsResponse(clientPayload));
    } catch (error) {
      if (reqSignal.aborted) throw error;
      return models;
    }
  }, timeoutMs, "CPA model discovery", signal);
}
