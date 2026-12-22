import { withNetworkTimeout } from "./network.ts";
import type { InputModality } from "./types.ts";

export interface CpaModel {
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

export async function fetchCpaModels(
  baseUrl: string,
  headers: Record<string, string> = {},
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<CpaModel[]> {
  return withNetworkTimeout(async (reqSignal) => {
    const response = await fetchCatalog(modelsEndpoint(baseUrl), headers, reqSignal);
    if (!response.ok) {
      throw new Error(`CPA model discovery failed: HTTP ${response.status} ${response.statusText}`);
    }
    return parseCpaModelsResponse(await response.json());
  }, timeoutMs, "CPA model discovery", signal);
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
