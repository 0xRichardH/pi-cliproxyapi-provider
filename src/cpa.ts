import { withNetworkTimeout } from "./network.ts";
import type { InputModality } from "./types.ts";

export interface CpaClientModelCapabilities {
  supported_reasoning_levels?: string[];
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

export interface CpaModelLimits {
  contextWindow?: number;
  maxTokens?: number;
  input?: InputModality[];
}

export type CpaModelLimitsById = Record<string, CpaModelLimits>;

export interface CpaModelsResponse {
  object?: string;
  data?: unknown[];
}

export interface CpaClientModelsResponse {
  models?: unknown[];
}

export function modelsEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
  return url.href;
}

export function modelLimitsEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1beta/models`;
  return url.href;
}

async function fetchCatalog(endpoint: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  let url = new URL(endpoint);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(url.href, {
      headers: { Accept: "application/json", ...headers },
      signal,
      redirect: "manual",
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.origin !== url.origin) throw new Error("CPA discovery refused a cross-origin redirect");
    url = next;
  }
  throw new Error("Too many CPA discovery redirects");
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function modelLimits(contextWindow: unknown, maxTokens: unknown, input: unknown): CpaModelLimits | undefined {
  const limits: CpaModelLimits = {};
  if (isPositiveInteger(contextWindow)) limits.contextWindow = contextWindow;
  if (isPositiveInteger(maxTokens)) limits.maxTokens = maxTokens;
  if (Array.isArray(input) && input.length > 0 && input.every(entry => typeof entry === "string" && entry.trim())) {
    limits.input = input.some((entry) => entry.trim().toLowerCase() === "image") ? ["text", "image"] : ["text"];
  }
  return Object.keys(limits).length > 0 ? limits : undefined;
}

export function parseCpaModelLimitsResponse(payload: unknown): CpaModelLimitsById {
  const entries = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(entries)) throw new Error("CPA /v1beta/models response must contain a models array");
  const limitsById = new Map<string, CpaModelLimits>();
  let valid = false;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.name !== "string") continue;
    const id = record.name.replace(/^models\//, "").trim();
    if (!id) continue;
    const limits = modelLimits(record.inputTokenLimit, record.outputTokenLimit, record.supportedInputModalities);
    if (limits) limitsById.set(id, limits);
    if (limits || !("inputTokenLimit" in record || "outputTokenLimit" in record || "supportedInputModalities" in record)) valid = true;
  }
  if (!valid && entries.length) throw new Error("CPA model limits contain only invalid entries");
  return Object.fromEntries(limitsById);
}

export function parseCpaModelLimitsCache(payload: unknown): CpaModelLimitsById {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("CPA model limits snapshot must be an object");
  }
  return Object.fromEntries(Object.entries(payload).flatMap(([id, entry]) => {
    const record = (entry ?? {}) as Record<string, unknown>;
    const limits = modelLimits(record.contextWindow, record.maxTokens, record.input);
    return limits ? [[id, limits]] : [];
  }));
}

export function clientModelsEndpoint(baseUrl: string): string {
  const url = new URL(modelsEndpoint(baseUrl));
  url.searchParams.set("client_version", "pi");
  return url.href;
}

function positiveInteger(value: unknown): number | undefined {
  return isPositiveInteger(value) ? value : undefined;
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
  const contextWindow = positiveInteger(record.context_window) ?? positiveInteger(record.max_context_window);
  const maxTokens = positiveInteger(record.max_tokens);
  const inputModalities = parseStringList(record.input_modalities);

  return {
    ...(supportedReasoningLevels !== undefined ? { supported_reasoning_levels: supportedReasoningLevels } : {}),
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
  const models = await withNetworkTimeout(async (reqSignal) => {
    const response = await fetchCatalog(modelsEndpoint(baseUrl), headers, reqSignal);
    if (!response.ok) {
      throw new Error(`CPA model discovery failed: HTTP ${response.status} ${response.statusText}`);
    }
    return parseCpaModelsResponse(await response.json());
  }, timeoutMs, "CPA model discovery", signal);

  try {
    const capabilities = await withNetworkTimeout(async (reqSignal) => {
      const clientResponse = await fetchCatalog(clientModelsEndpoint(baseUrl), headers, reqSignal);
      if (!clientResponse.ok) return undefined;
      return parseCpaClientModelsResponse(await clientResponse.json());
    }, timeoutMs, "CPA model capabilities", signal);
    return capabilities ? mergeClientCapabilities(models, capabilities) : models;
  } catch (error) {
    if (signal?.aborted) throw error;
    return models;
  }
}

export async function fetchCpaModelLimits(
  baseUrl: string,
  headers: Record<string, string> = {},
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<CpaModelLimitsById> {
  return withNetworkTimeout(async (reqSignal) => {
    const response = await fetchCatalog(modelLimitsEndpoint(baseUrl), headers, reqSignal);
    if (!response.ok) {
      throw new Error(`CPA model limits fetch failed: HTTP ${response.status} ${response.statusText}`);
    }
    return parseCpaModelLimitsResponse(await response.json());
  }, timeoutMs, "CPA model limits fetch", signal);
}
