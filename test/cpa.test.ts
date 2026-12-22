import test from "node:test";
import assert from "node:assert/strict";
import {
  clientModelsEndpoint,
  fetchCpaModelLimits,
  modelLimitsEndpoint,
  parseCpaModelLimitsResponse,
  fetchCpaModels,
  modelsEndpoint,
  parseCpaClientModelsResponse,
  parseCpaModelsCache,
  parseCpaModelsResponse,
} from "../src/cpa.ts";

test("builds the OpenAI-compatible and client-versioned models endpoints from a /v1 base URL", () => {
  assert.equal(modelsEndpoint("http://localhost:8317/v1"), "http://localhost:8317/v1/models");
  assert.equal(modelsEndpoint("http://localhost:8317/v1/"), "http://localhost:8317/v1/models");
  assert.equal(clientModelsEndpoint("http://localhost:8317/v1"), "http://localhost:8317/v1/models?client_version=pi");
  assert.equal(clientModelsEndpoint("http://localhost:8317/v1/"), "http://localhost:8317/v1/models?client_version=pi");
});

test("parses /v1/models responses and keeps only model entries with IDs", () => {
  const models = parseCpaModelsResponse({
    object: "list",
    data: [
      { id: "gpt-5.5", object: "model", owned_by: "openai", created: 1 },
      { object: "model", owned_by: "broken" },
      { id: "claude-sonnet-4-6", object: "model", owned_by: "antigravity" }
    ]
  });

  assert.deepEqual(models.map((model) => model.id), ["claude-sonnet-4-6", "gpt-5.5"]);
  assert.equal(models.find((model) => model.id === "gpt-5.5")?.owned_by, "openai");
});

test("parses /v1/models?client_version=pi capability entries", () => {
  const capabilities = parseCpaClientModelsResponse({
    models: [
      {
        slug: "gemini-4-neon",
        supported_reasoning_levels: [
          { effort: "low", description: "Fast" },
          { effort: "MEDIUM" },
          { effort: "high" },
          { effort: "xhigh" },
          { effort: "high" },
        ],
        default_reasoning_level: "Medium",
        context_window: 1048576,
        max_context_window: 2000000,
        max_tokens: 262144,
        input_modalities: ["Text", "IMAGE", "audio", "image"],
      },
      {
        slug: "claude-opus-5-5-low",
        supported_reasoning_levels: [{ effort: "low" }],
        context_window: 0,
        max_context_window: 1000000,
        max_tokens: 128000,
        input_modalities: ["image"],
      },
      {
        slug: "tab_flash_lite_preview",
        supported_reasoning_levels: [],
        context_window: -1,
        max_tokens: 8192,
      },
      { display_name: "missing slug" },
    ],
  });

  assert.deepEqual(capabilities.get("gemini-4-neon"), {
    supported_reasoning_levels: ["low", "medium", "high", "xhigh"],
    context_window: 1048576,
    max_tokens: 262144,
    input_modalities: ["text", "image", "audio"],
  });
  assert.deepEqual(capabilities.get("claude-opus-5-5-low"), {
    supported_reasoning_levels: ["low"],
    context_window: 1000000,
    max_tokens: 128000,
    input_modalities: ["image"],
  });
  assert.deepEqual(capabilities.get("tab_flash_lite_preview"), {
    supported_reasoning_levels: [],
    max_tokens: 8192,
  });
});

test("round-trips legacy and capability-enriched CPA model caches", () => {
  const parsed = parseCpaModelsCache([
    { id: "legacy-model", object: "model", owned_by: "openai" },
    {
      id: "gemini-4-neon",
      object: "model",
      owned_by: "antigravity",
      supported_reasoning_levels: ["low", "medium", "high", "xhigh"],
      default_reasoning_level: "medium",
      context_window: 1048576,
      max_tokens: 262144,
      input_modalities: ["text", "image"],
    },
  ]);

  assert.deepEqual(parsed.find((model) => model.id === "legacy-model"), {
    id: "legacy-model",
    object: "model",
    owned_by: "openai",
    created: undefined,
  });
  assert.deepEqual(parsed.find((model) => model.id === "gemini-4-neon"), {
    id: "gemini-4-neon",
    object: "model",
    owned_by: "antigravity",
    created: undefined,
    supported_reasoning_levels: ["low", "medium", "high", "xhigh"],
    context_window: 1048576,
    max_tokens: 262144,
    input_modalities: ["text", "image"],
  });
  assert.equal("default_reasoning_level" in (parsed.find((model) => model.id === "gemini-4-neon") ?? {}), false);
});

test("merges /v1/models owners with /v1/models?client_version=pi capabilities", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = String(url);
    requestedUrls.push(target);
    if (target.endsWith("?client_version=pi")) {
      return new Response(JSON.stringify({
        models: [
          {
            slug: "gemini-4-neon",
            supported_reasoning_levels: [
              { effort: "low" },
              { effort: "medium" },
              { effort: "high" },
              { effort: "xhigh" },
            ],
            default_reasoning_level: "medium",
            context_window: 1048576,
            max_tokens: 262144,
            input_modalities: ["audio", "image", "text"],
          },
          {
            slug: "gemini-4-neon-high",
            supported_reasoning_levels: [{ effort: "high" }],
            context_window: 1048576,
            max_tokens: 262144,
            input_modalities: ["text", "image"],
          },
        ],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      object: "list",
      data: [
        { id: "gemini-4-neon", object: "model", owned_by: "antigravity" },
        { id: "gemini-4-neon-high", object: "model", owned_by: "antigravity" },
      ],
    }), { status: 200 });
  }) as typeof fetch;

  try {
    const models = await fetchCpaModels("http://localhost:8317/v1");
    assert.deepEqual(requestedUrls, [
      "http://localhost:8317/v1/models",
      "http://localhost:8317/v1/models?client_version=pi",
    ]);
    const neon = models.find((model) => model.id === "gemini-4-neon");
    assert.equal(neon?.owned_by, "antigravity");
    assert.deepEqual(neon?.supported_reasoning_levels, ["low", "medium", "high", "xhigh"]);
    assert.equal(neon?.context_window, 1048576);
    assert.equal(neon?.max_tokens, 262144);
    assert.deepEqual(neon?.input_modalities, ["audio", "image", "text"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("keeps /v1/models discovery working when /v1/models?client_version=pi fails or returns a plain list", async () => {
  const originalFetch = globalThis.fetch;
  for (const mode of ["404", "plain-list", "invalid-json"] as const) {
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("?client_version=pi")) {
        if (mode === "404") return new Response("not found", { status: 404 });
        if (mode === "invalid-json") return new Response("not json", { status: 200 });
        return new Response(JSON.stringify({ object: "list", data: [{ id: "gemini-4-neon" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        object: "list",
        data: [{ id: "gemini-4-neon", object: "model", owned_by: "antigravity" }],
      }), { status: 200 });
    }) as typeof fetch;

    try {
      const models = await fetchCpaModels("http://localhost:8317/v1");
      assert.equal(models.length, 1);
      assert.equal(models[0].id, "gemini-4-neon");
      assert.equal(models[0].owned_by, "antigravity");
      assert.equal(models[0].supported_reasoning_levels, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test("aborts CPA model discovery instead of waiting forever on a stuck network fetch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  })) as typeof fetch;

  try {
    await assert.rejects(
      () => fetchCpaModels("http://localhost:8317/v1", {}, 1),
      /timed out after 1ms/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a stalled capability lookup preserves discovered IDs and owners", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url) => String(url).includes("client_version")
    ? new Promise<Response>(() => {})
    : Response.json({ data: [{ id: "gemini-4-neon", owned_by: "antigravity" }] })) as typeof fetch;
  try {
    const models = await fetchCpaModels("http://localhost:8317/v1", {}, 25);
    assert.deepEqual(models.map(model => [model.id, model.owned_by]), [["gemini-4-neon", "antigravity"]]);
  } finally {
    globalThis.fetch = original;
  }
});

test("caller cancellation during capability enrichment still aborts discovery", async () => {
  const original = globalThis.fetch;
  const caller = new AbortController();
  globalThis.fetch = (async (url, init) => {
    if (!String(url).includes("client_version")) return Response.json({ data: [{ id: "gemini-4-neon" }] });
    caller.abort(new Error("caller cancelled"));
    init?.signal?.throwIfAborted();
    return Response.json({ models: [] });
  }) as typeof fetch;
  try {
    await assert.rejects(fetchCpaModels("http://localhost:8317/v1", {}, 500, caller.signal), /caller cancelled/);
  } finally {
    globalThis.fetch = original;
  }
});

test("aborts CPA model discovery when response body parsing stalls", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: () => new Promise(() => {}),
  })) as typeof fetch;

  try {
    const result = await Promise.race([
      fetchCpaModels("http://localhost:8317/v1", {}, 1).catch((error: Error) => error.message),
      new Promise<string>((resolve) => setTimeout(() => resolve("still pending"), 25)),
    ]);

    assert.match(result, /timed out after 1ms/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("derives the Gemini-format limits endpoint from a /v1 base URL", () => {
  assert.equal(modelLimitsEndpoint("https://v1"), "https://v1/v1beta/models");
  assert.equal(modelLimitsEndpoint("https://proxy.test:8443/acme/v1/?tenant=a"), "https://proxy.test:8443/acme/v1beta/models?tenant=a");
  assert.equal(modelLimitsEndpoint("http://127.0.0.1:8317/v1"), "http://127.0.0.1:8317/v1beta/models");
  assert.equal(modelLimitsEndpoint("http://127.0.0.1:8317/v1/"), "http://127.0.0.1:8317/v1beta/models");
});

test("discovery follows same-origin redirects without sending credentials to another origin", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (url, init) => {
    requests.push(String(url));
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("x-api-key"), "fixture");
    return new Response(null, { status: 302, headers: { location: requests.length % 2 ? "/next" : "https://other.test/" } });
  }) as typeof fetch;
  try {
    for (const discover of [fetchCpaModelLimits, fetchCpaModels]) {
      await assert.rejects(discover("https://proxy.test/v1", { "x-api-key": "fixture" }), /origin/);
    }
    assert.deepEqual(requests, ["https://proxy.test/v1beta/models", "https://proxy.test/next", "https://proxy.test/v1/models", "https://proxy.test/next"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("parses /v1beta/models limits and keeps only positive integers", () => {
  const limits = parseCpaModelLimitsResponse({
    models: [
      { name: "models/gpt-6.3-astra", inputTokenLimit: 272000, outputTokenLimit: 128000, supportedInputModalities: ["TEXT", "IMAGE", "AUDIO"] },
      { name: "models/acme/claude-opus-5-5", inputTokenLimit: 1000000, outputTokenLimit: 0, supportedInputModalities: ["text"] },
      { name: "models/broken", inputTokenLimit: 1.5, outputTokenLimit: "128000" },
      { name: "models/gpt-image-2" },
      { inputTokenLimit: 1 },
    ],
  });

  assert.deepEqual(limits, {
    "gpt-6.3-astra": { contextWindow: 272000, maxTokens: 128000, input: ["text", "image"] },
    "acme/claude-opus-5-5": { contextWindow: 1000000, input: ["text"] },
  });
  assert.throws(() => parseCpaModelLimitsResponse({ data: [] }), /models array/);
  assert.throws(() => parseCpaModelLimitsResponse({ models: [null, {}] }), /invalid/);
  assert.throws(() => parseCpaModelLimitsResponse({ models: [{ name: "models/x", inputTokenLimit: "bad" }] }), /invalid/);
  assert.deepEqual(parseCpaModelLimitsResponse({ models: [{ name: "models/image" }] }), {});
});
