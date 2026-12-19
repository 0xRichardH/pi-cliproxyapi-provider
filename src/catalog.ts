import { cpaModelLimitsCachePath, cpaModelsCachePath, discoveryHeaders, modelsDevCachePath } from "./discovery.ts";
import { readCache, writeCache, type CacheEnvelope } from "./cache.ts";
import {
  fetchCpaModelLimits,
  fetchCpaModels,
  parseCpaModelLimitsCache,
  parseCpaModelsCache,
  type CpaModel,
  type CpaModelLimitsById,
} from "./cpa.ts";
import { fetchModelsDevCatalog, hasSourceProviderMetadata, parseModelsDevCatalog, readBundledModelsDevFallback } from "./models-dev.ts";
import { buildProviderModels, type BuildProviderModelsResult } from "./provider.ts";
import type { Gpt56ContextWindowMode } from "./settings.ts";
import type { CpaProviderConfig, ModelsDevCatalog } from "./types.ts";

export type MetadataSource = "cache" | "bundled" | "disabled";
export type RefreshTarget = "models" | "metadata" | "all";

export interface CatalogSnapshot {
  cpaModels: CpaModel[];
  cpaUpdatedAt?: number;
  cpaLimits: CpaModelLimitsById;
  cpaLimitsUpdatedAt?: number;
  metadata: ModelsDevCatalog;
  metadataUpdatedAt?: number;
  metadataSource: MetadataSource;
  gpt56ContextWindow: Gpt56ContextWindowMode;
  built: BuildProviderModelsResult;
}

type SnapshotSources = Omit<CatalogSnapshot, "gpt56ContextWindow" | "built">;

export interface SourceRefreshResult {
  attempted: boolean;
  updated: boolean;
  changed: boolean;
  error?: unknown;
}

export interface CatalogRefreshResult {
  snapshot: CatalogSnapshot;
  models: SourceRefreshResult;
  metadata: SourceRefreshResult;
}

export interface ProviderCatalogOptions {
  config: CpaProviderConfig;
  gpt56ContextWindow: Gpt56ContextWindowMode;
  bundledModelsDevPath: string;
  backgroundTimeoutMs?: number;
  manualTimeoutMs?: number;
  writeSnapshot?: typeof writeCache;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export class ProviderCatalog {
  private snapshot?: CatalogSnapshot;
  private activeRefresh?: Promise<CatalogRefreshResult>;
  private activeRefreshTarget?: RefreshTarget;
  private activeRefreshMode?: "background" | "manual";
  private activeRefreshController?: AbortController;
  private readonly activeRefreshWaiters = new Set<symbol>();
  private readonly options: ProviderCatalogOptions;

  constructor(options: ProviderCatalogOptions) {
    this.options = options;
  }

  async load(): Promise<CatalogSnapshot> {
    const cpaCache = await readCache(cpaModelsCachePath(this.options.config), parseCpaModelsCache);
    const limitsCache = await readCache(cpaModelLimitsCachePath(this.options.config), parseCpaModelLimitsCache);
    const metadataSnapshot = await this.loadMetadata();
    return this.setSnapshot({
      cpaModels: cpaCache?.data ?? [],
      cpaUpdatedAt: cpaCache?.fetchedAt,
      cpaLimits: limitsCache?.data ?? {},
      cpaLimitsUpdatedAt: limitsCache?.fetchedAt,
      metadata: metadataSnapshot.data,
      metadataUpdatedAt: metadataSnapshot.fetchedAt,
      metadataSource: metadataSnapshot.source,
    });
  }

  async refresh(
    target: RefreshTarget = "all",
    mode: "background" | "manual" = "manual",
    getDiscoveryApiKey?: () => Promise<string | undefined>,
    signal?: AbortSignal,
  ): Promise<CatalogRefreshResult> {
    if (this.activeRefresh) {
      if (this.activeRefreshTarget === target && this.activeRefreshMode === mode) {
        return this.waitForActiveRefresh(signal);
      }
      await this.activeRefresh;
    }

    const controller = new AbortController();
    this.activeRefreshTarget = target;
    this.activeRefreshMode = mode;
    this.activeRefreshController = controller;
    this.activeRefresh = this.performRefresh(target, mode, getDiscoveryApiKey, controller.signal).finally(() => {
      this.activeRefresh = undefined;
      this.activeRefreshTarget = undefined;
      this.activeRefreshMode = undefined;
      this.activeRefreshController = undefined;
      this.activeRefreshWaiters.clear();
    });
    return this.waitForActiveRefresh(signal);
  }

  current(): CatalogSnapshot | undefined {
    return this.snapshot;
  }

  private async waitForActiveRefresh(signal?: AbortSignal): Promise<CatalogRefreshResult> {
    const refresh = this.activeRefresh;
    if (!refresh) throw new Error("No active refresh");
    if (signal?.aborted) throw signal.reason ?? new Error("Refresh aborted");

    const waiter = Symbol("refresh-waiter");
    this.activeRefreshWaiters.add(waiter);
    let onAbort: (() => void) | undefined;
    const aborted = signal
      ? new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          this.activeRefreshWaiters.delete(waiter);
          if (this.activeRefreshWaiters.size === 0) {
            this.activeRefreshController?.abort(signal.reason ?? new Error("Refresh aborted"));
          }
          reject(signal.reason ?? new Error("Refresh aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
      : undefined;

    try {
      return await (aborted ? Promise.race([refresh, aborted]) : refresh);
    } finally {
      this.activeRefreshWaiters.delete(waiter);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private async performRefresh(
    target: RefreshTarget,
    mode: "background" | "manual",
    getDiscoveryApiKey?: () => Promise<string | undefined>,
    signal?: AbortSignal,
  ): Promise<CatalogRefreshResult> {
    const current = this.snapshot ?? await this.load();
    const sources: SnapshotSources = { ...current };

    const models: SourceRefreshResult = { attempted: target !== "metadata", updated: false, changed: false };
    const metadataResult: SourceRefreshResult = { attempted: target !== "models" && this.options.config.modelsDevEnabled, updated: false, changed: false };

    if (models.attempted) {
      let limitsRequest: Promise<CacheEnvelope<CpaModelLimitsById> | undefined> = Promise.resolve(undefined);
      try {
        const requiresKey = this.options.config.authRequired && this.options.config.authHeader;
        const apiKey = requiresKey ? await getDiscoveryApiKey?.() : undefined;
        if (requiresKey && !apiKey) {
          throw new Error("CPA discovery requires a resolved credential");
        }
        const headers = discoveryHeaders(this.options.config, apiKey);
        const timeoutMs = mode === "background" ? this.options.backgroundTimeoutMs ?? 2_000 : this.options.manualTimeoutMs ?? 10_000;
        limitsRequest = this.refreshCpaLimits(headers, timeoutMs, signal);
        const fresh = await fetchCpaModels(this.options.config.baseUrl, headers, timeoutMs, signal);
        if (mode === "background" && current.cpaModels.length > 0 && fresh.length === 0) {
          throw new Error("CPA automatic discovery returned no models; retained the last successful snapshot");
        }
        const freshUpdatedAt = Date.now();
        const changed = !sameJson(current.cpaModels, fresh);
        await (this.options.writeSnapshot ?? writeCache)(cpaModelsCachePath(this.options.config), fresh, freshUpdatedAt);
        sources.cpaModels = fresh;
        sources.cpaUpdatedAt = freshUpdatedAt;
        models.changed = changed;
        models.updated = true;
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        models.error = error;
      }
      const limits = await limitsRequest;
      if (limits) {
        models.changed ||= !sameJson(current.cpaLimits, limits.data);
        sources.cpaLimits = limits.data;
        sources.cpaLimitsUpdatedAt = limits.fetchedAt;
      }
    }

    if (metadataResult.attempted) {
      try {
        const fresh = await fetchModelsDevCatalog(this.options.manualTimeoutMs ?? 10_000, signal);
        const freshUpdatedAt = Date.now();
        const changed = !sameJson(current.metadata, fresh);
        await (this.options.writeSnapshot ?? writeCache)(modelsDevCachePath(), fresh, freshUpdatedAt);
        sources.metadata = fresh;
        sources.metadataUpdatedAt = freshUpdatedAt;
        sources.metadataSource = "cache";
        metadataResult.changed = changed;
        metadataResult.updated = true;
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        metadataResult.error = error;
      }
    }

    const snapshot = this.setSnapshot(sources);
    return { snapshot, models, metadata: metadataResult };
  }

  private async refreshCpaLimits(
    headers: Record<string, string>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<CacheEnvelope<CpaModelLimitsById> | undefined> {
    try {
      const data = await fetchCpaModelLimits(this.options.config.baseUrl, headers, timeoutMs, signal);
      const fetchedAt = Date.now();
      await (this.options.writeSnapshot ?? writeCache)(cpaModelLimitsCachePath(this.options.config), data, fetchedAt);
      return { fetchedAt, data };
    } catch {
      return undefined;
    }
  }

  private async loadMetadata(): Promise<{ data: ModelsDevCatalog; fetchedAt?: number; source: MetadataSource }> {
    if (!this.options.config.modelsDevEnabled) return { data: {}, source: "disabled" };
    const cached = await readCache(modelsDevCachePath(), parseModelsDevCatalog);
    if (cached && hasSourceProviderMetadata(cached.data)) {
      return { data: cached.data, fetchedAt: cached.fetchedAt, source: "cache" };
    }
    return { data: await readBundledModelsDevFallback(this.options.bundledModelsDevPath), source: "bundled" };
  }

  private setSnapshot(sources: SnapshotSources): CatalogSnapshot {
    this.snapshot = {
      ...sources,
      gpt56ContextWindow: this.options.gpt56ContextWindow,
      built: buildProviderModels(
        sources.cpaModels,
        sources.metadata,
        this.options.config.modelAliases,
        this.options.gpt56ContextWindow,
        this.options.config.modelOverrides,
        this.options.config.metadataFallbackProvider,
        sources.cpaLimits,
      ),
    };
    return this.snapshot;
  }
}

export function cacheAge(envelope: Pick<CacheEnvelope<unknown>, "fetchedAt"> | undefined, now = Date.now()): string {
  if (!envelope) return "missing";
  const seconds = Math.max(0, Math.round((now - envelope.fetchedAt) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}
