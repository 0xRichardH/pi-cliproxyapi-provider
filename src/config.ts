import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  CpaProviderConfig,
  ProviderModelOverride,
  ProviderModelOverrideLayer,
  ProviderModelOverrideLayers,
  ProviderModelOverrides,
} from "./types.ts";

export type ConfigLayer = Partial<CpaProviderConfig>;

export const CONTEXT_WINDOW_PRESETS = [128000, 272000, 512000, 1000000] as const;
export const MAX_TOKEN_PRESETS = [4096, 8192, 16384, 32768, 65536, 128000] as const;

export const DEFAULT_CONFIG: CpaProviderConfig = {
  providerName: "cpa",
  baseUrl: "http://localhost:8317/v1",
  authRequired: true,
  authHeader: true,
  headers: {},
  modelsDevEnabled: true,
  metadataFallbackProvider: "openrouter",
  modelAliases: {},
  modelOverrides: {},
  grammarToolModels: [],
};

export function globalConfigPath(): string {
  return join(homedir(), ".pi", "agent", "pi-cliproxyapi-provider", "config.json");
}

export function projectConfigPath(cwd: string): string {
  return join(cwd, ".pi", "pi-cliproxyapi-provider", "config.json");
}

export function cacheDir(): string {
  return join(homedir(), ".cache", "pi-cliproxyapi-provider");
}

export function providerCacheKey(config: Pick<CpaProviderConfig, "providerName" | "baseUrl">): string {
  return Buffer.from(`${config.providerName}\n${config.baseUrl}`).toString("base64url");
}

export function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function normalizeMetadataFallbackProvider(value: string | null): string | null {
  return value?.trim().toLowerCase() === "none" ? null : value;
}

function parseGrammarToolModels(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`grammarToolModels must be an array of exact route ids in config file: ${path}`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || entry.trim() === "" || entry !== entry.trim()) {
      throw new Error(`grammarToolModels entries must be non-empty exact route ids in config file: ${path}`);
    }
    return entry;
  });
}

function normalizeConfig(config: CpaProviderConfig): CpaProviderConfig {
  return {
    ...config,
    authHeader: config.authRequired ? config.authHeader : false,
    metadataFallbackProvider: normalizeMetadataFallbackProvider(config.metadataFallbackProvider),
    grammarToolModels: [...(config.grammarToolModels ?? [])],
  };
}

function safeProjectConfig(projectConfig?: ConfigLayer): ConfigLayer | undefined {
  if (!projectConfig) return undefined;
  return {
    ...(projectConfig.metadataFallbackProvider !== undefined
      ? { metadataFallbackProvider: projectConfig.metadataFallbackProvider }
      : {}),
    ...(projectConfig.modelAliases !== undefined ? { modelAliases: projectConfig.modelAliases } : {}),
    ...(projectConfig.modelOverrides !== undefined ? { modelOverrides: projectConfig.modelOverrides } : {}),
    ...(projectConfig.grammarToolModels !== undefined ? { grammarToolModels: projectConfig.grammarToolModels } : {}),
  };
}

function mergeModelOverrides(
  base: ProviderModelOverrides,
  layer: ProviderModelOverrideLayers | undefined,
): ProviderModelOverrides {
  if (!layer) return base;
  const merged = { ...base };
  for (const [modelId, override] of Object.entries(layer)) {
    const next = { ...merged[modelId] } as ProviderModelOverride;
    for (const field of ["reasoning", "contextWindow", "maxTokens"] as const) {
      const value = override[field];
      if (value === null) delete next[field];
      else if (value !== undefined) (next as Record<string, boolean | number>)[field] = value;
    }
    if (Object.keys(next).length === 0) delete merged[modelId];
    else merged[modelId] = next;
  }
  return merged;
}

function projectConfigLayer(value: unknown, path: string): ConfigLayer {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Project config file must contain a JSON object: ${path}`);
  }

  const record = value as Record<string, unknown>;
  if (
    record.metadataFallbackProvider !== undefined &&
    record.metadataFallbackProvider !== null &&
    (typeof record.metadataFallbackProvider !== "string" || !record.metadataFallbackProvider.trim())
  ) {
    throw new Error(`metadataFallbackProvider must be a non-empty string or null in project config file: ${path}`);
  }
  if (record.modelAliases !== undefined && !isStringMap(record.modelAliases)) {
    throw new Error(`modelAliases must be an object with string values in project config file: ${path}`);
  }
  const modelOverrides = record.modelOverrides === undefined
    ? undefined
    : parseModelOverrides(record.modelOverrides, "project");
  const grammarToolModels = record.grammarToolModels === undefined
    ? undefined
    : parseGrammarToolModels(record.grammarToolModels, path);

  return safeProjectConfig({
    ...record,
    ...(modelOverrides ? { modelOverrides } : {}),
    ...(grammarToolModels !== undefined ? { grammarToolModels } : {}),
  } as ConfigLayer) ?? {};
}

function mergeLayer(base: CpaProviderConfig, layer?: ConfigLayer): CpaProviderConfig {
  if (!layer) return base;
  return {
    ...base,
    ...layer,
    headers: { ...base.headers, ...(layer.headers ?? {}) },
    modelAliases: { ...base.modelAliases, ...(layer.modelAliases ?? {}) },
    modelOverrides: mergeModelOverrides(base.modelOverrides, layer.modelOverrides),
  };
}

function envLayer(env: NodeJS.ProcessEnv): ConfigLayer {
  const authRequired = parseBooleanEnv(env.CLIPROXYAPI_AUTH_REQUIRED);
  const authHeader = parseBooleanEnv(env.CLIPROXYAPI_AUTH_HEADER);
  const modelsDevEnabled = parseBooleanEnv(env.CLIPROXYAPI_MODELS_DEV_ENABLED);
  const metadataFallbackProvider = env.CLIPROXYAPI_METADATA_FALLBACK_PROVIDER?.trim();
  return {
    ...(env.CLIPROXYAPI_BASE_URL ? { baseUrl: env.CLIPROXYAPI_BASE_URL } : {}),
    ...(env.CLIPROXYAPI_PROVIDER_NAME ? { providerName: env.CLIPROXYAPI_PROVIDER_NAME } : {}),
    ...(authRequired !== undefined ? { authRequired } : {}),
    ...(authHeader !== undefined ? { authHeader } : {}),
    ...(modelsDevEnabled !== undefined ? { modelsDevEnabled } : {}),
    ...(metadataFallbackProvider ? { metadataFallbackProvider } : {}),
  };
}

export function mergeConfigLayers(
  globalConfig?: ConfigLayer,
  projectConfig?: ConfigLayer,
  env: NodeJS.ProcessEnv = process.env,
): CpaProviderConfig {
  const envConfig = envLayer(env);
  return normalizeConfig(mergeLayer(mergeLayer(mergeLayer(DEFAULT_CONFIG, globalConfig), safeProjectConfig(projectConfig)), envConfig));
}

function isStringMap(value: unknown): value is Record<string, string> {
  return !!value
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.values(value).every((entry) => typeof entry === "string");
}

function isAllowedPreset(value: unknown, presets: readonly number[]): value is number {
  return typeof value === "number" && presets.includes(value);
}

function parseModelOverrides(value: unknown, scope: string): ProviderModelOverrideLayers {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`modelOverrides must be an object in ${scope} config file`);
  }

  const parsed: ProviderModelOverrideLayers = {};
  for (const [modelId, rawOverride] of Object.entries(value)) {
    if (!modelId.trim()) throw new Error(`modelOverrides keys must be non-empty model IDs in ${scope} config file`);
    if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) {
      throw new Error(`modelOverrides.${modelId} must be an object in ${scope} config file`);
    }

    const record = rawOverride as Record<string, unknown>;
    const unknown = Object.keys(record).filter(
      (key) => key !== "reasoning" && key !== "contextWindow" && key !== "maxTokens",
    );
    if (unknown.length > 0) {
      throw new Error(`modelOverrides.${modelId} contains unsupported fields: ${unknown.join(", ")}`);
    }
    const nullable = scope === "project";
    if (record.reasoning !== undefined && typeof record.reasoning !== "boolean" && !(nullable && record.reasoning === null)) {
      throw new Error(`modelOverrides.${modelId}.reasoning must be a boolean${nullable ? " or null" : ""} in ${scope} config file`);
    }
    const presets = { contextWindow: CONTEXT_WINDOW_PRESETS, maxTokens: MAX_TOKEN_PRESETS };
    for (const field of ["contextWindow", "maxTokens"] as const) {
      const value = record[field];
      if (value !== undefined && !isAllowedPreset(value, presets[field]) && !(nullable && value === null)) {
        throw new Error(`modelOverrides.${modelId}.${field} must be one of ${presets[field].join(", ")}${nullable ? " or null" : ""} in ${scope} config file`);
      }
    }

    parsed[modelId] = {
      ...(record.reasoning !== undefined ? { reasoning: record.reasoning as boolean | null } : {}),
      ...(record.contextWindow !== undefined ? { contextWindow: record.contextWindow as number | null } : {}),
      ...(record.maxTokens !== undefined ? { maxTokens: record.maxTokens as number | null } : {}),
    } satisfies ProviderModelOverrideLayer;
  }
  return parsed;
}

const ALLOWED_API_KEY_COMMANDS = new Map<string, readonly string[]>([
  ["bw", ["get"]],
  ["op", ["read"]],
  ["cat", []],
  ["secret-tool", ["lookup"]],
  ["gpg", ["--decrypt", "-d"]],
  ["pass", ["show"]],
  ["security", ["find-generic-password", "find-internet-password"]],
]);

const API_KEY_COMMAND_USAGE = "bw get, op read, cat, secret-tool lookup, gpg --decrypt, pass show, security find-generic-password";

function validateApiKeyCommand(value: string, path: string): void {
  const command = value.slice(1);
  const tokens: string[] = [];
  let token = "";
  let quote: "'" | '"' | undefined;
  for (const char of command) {
    if (char === "\n" || char === "\r") {
      throw new Error(`apiKey command must be one of: ${API_KEY_COMMAND_USAGE} in config file: ${path}`);
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else token += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/u.test(char)) {
      if (token) {
        tokens.push(token);
        token = "";
      }
      continue;
    }
    if (";&|<>$()`\\".includes(char)) {
      throw new Error(`apiKey command must be one of: ${API_KEY_COMMAND_USAGE} without shell operators in config file: ${path}`);
    }
    token += char;
  }
  if (quote) throw new Error(`apiKey command has an unterminated quote in config file: ${path}`);
  if (token) tokens.push(token);
  const allowedSubcommands = ALLOWED_API_KEY_COMMANDS.get(tokens[0] ?? "");
  if (!allowedSubcommands || (allowedSubcommands.length > 0 && !allowedSubcommands.includes(tokens[1] ?? ""))) {
    throw new Error(`apiKey command must be one of: ${API_KEY_COMMAND_USAGE} in config file: ${path}`);
  }
}

function validateConfigLayer(value: unknown, path: string): ConfigLayer {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Config file must contain a JSON object: ${path}`);
  }

  const record = value as Record<string, unknown>;
  const stringFields = ["providerName", "baseUrl"];
  for (const field of stringFields) {
    if (record[field] !== undefined && typeof record[field] !== "string") {
      throw new Error(`${field} must be a string in config file: ${path}`);
    }
  }
  if (
    record.metadataFallbackProvider !== undefined &&
    record.metadataFallbackProvider !== null &&
    (typeof record.metadataFallbackProvider !== "string" || !record.metadataFallbackProvider.trim())
  ) {
    throw new Error(`metadataFallbackProvider must be a non-empty string or null in config file: ${path}`);
  }

  if (record.apiKey !== undefined && (typeof record.apiKey !== "string" || !record.apiKey.trim())) {
    throw new Error(`apiKey must be a non-empty string in config file: ${path}`);
  }
  if (typeof record.apiKey === "string" && record.apiKey.startsWith("!")) {
    validateApiKeyCommand(record.apiKey, path);
  }

  const booleanFields = ["authRequired", "authHeader", "modelsDevEnabled"];
  for (const field of booleanFields) {
    if (record[field] !== undefined && typeof record[field] !== "boolean") {
      throw new Error(`${field} must be a boolean in config file: ${path}`);
    }
  }

  if (record.headers !== undefined && !isStringMap(record.headers)) {
    throw new Error(`headers must be an object with string values in config file: ${path}`);
  }
  if (record.modelAliases !== undefined && !isStringMap(record.modelAliases)) {
    throw new Error(`modelAliases must be an object with string values in config file: ${path}`);
  }
  const modelOverrides = record.modelOverrides === undefined
    ? undefined
    : parseModelOverrides(record.modelOverrides, "global");
  const grammarToolModels = record.grammarToolModels === undefined
    ? undefined
    : parseGrammarToolModels(record.grammarToolModels, path);

  return {
    ...record,
    ...(modelOverrides ? { modelOverrides } : {}),
    ...(grammarToolModels !== undefined ? { grammarToolModels } : {}),
  } as ConfigLayer;
}

export function readConfigFile(path: string): ConfigLayer | undefined {
  if (!existsSync(path)) return undefined;
  return validateConfigLayer(JSON.parse(readFileSync(path, "utf8")), path);
}

export function readProjectConfigFile(path: string): ConfigLayer | undefined {
  if (!existsSync(path)) return undefined;
  return projectConfigLayer(JSON.parse(readFileSync(path, "utf8")), path);
}

export function loadConfig(cwd: string, env: NodeJS.ProcessEnv = process.env): CpaProviderConfig {
  return mergeConfigLayers(readConfigFile(globalConfigPath()), readProjectConfigFile(projectConfigPath(cwd)), env);
}

export function writeConfigFile(path: string, config: ConfigLayer): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function loadModelOverrideLayers(cwd: string): {
  global: ProviderModelOverrideLayers;
  project: ProviderModelOverrideLayers;
} {
  return {
    global: (readConfigFile(globalConfigPath())?.modelOverrides ?? {}) as ProviderModelOverrideLayers,
    project: (readProjectConfigFile(projectConfigPath(cwd))?.modelOverrides ?? {}) as ProviderModelOverrideLayers,
  };
}

export function saveModelOverride(
  cwd: string,
  modelId: string,
  override: ProviderModelOverrideLayer,
): { path: string; overrides: ProviderModelOverrideLayers } {
  const path = projectConfigPath(cwd);
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Config file must contain a JSON object: ${path}`);
    }
    raw = parsed as Record<string, unknown>;
  }

  const existing = raw.modelOverrides === undefined
    ? {}
    : parseModelOverrides(raw.modelOverrides, "project");
  const next = { ...existing };
  if (Object.keys(override).length === 0) delete next[modelId];
  else next[modelId] = override;
  writeConfigFile(path, { ...raw, modelOverrides: next } as ConfigLayer);
  return { path, overrides: next };
}
