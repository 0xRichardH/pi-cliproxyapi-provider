import test from "node:test";
import assert from "node:assert/strict";
import { parseCpaModelsResponse, modelsEndpoint, fetchCpaModels, modelLimitsEndpoint, parseCpaModelLimitsResponse } from "../src/cpa.ts";

test("builds the OpenAI-compatible models endpoint from a /v1 base URL", () => {
  assert.equal(modelsEndpoint("http://localhost:8317/v1"), "http://localhost:8317/v1/models");
  assert.equal(modelsEndpoint("http://localhost:8317/v1/"), "http://localhost:8317/v1/models");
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
  assert.equal(modelLimitsEndpoint("http://127.0.0.1:8317/v1"), "http://127.0.0.1:8317/v1beta/models");
  assert.equal(modelLimitsEndpoint("http://127.0.0.1:8317/v1/"), "http://127.0.0.1:8317/v1beta/models");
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
});
