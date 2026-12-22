import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProviderCatalog } from "../src/catalog.ts";
import { cpaModelLimitsCachePath, cpaModelsCachePath, modelsDevCachePath } from "../src/discovery.ts";
import { writeCache } from "../src/cache.ts";
import type { CpaProviderConfig } from "../src/types.ts";

const config: CpaProviderConfig = {
  providerName: "cpa-catalog-test",
  baseUrl: "http://cliproxyapi.test/v1",
  authRequired: false,
  authHeader: false,
  headers: {},
  modelsDevEnabled: true,
  metadataFallbackProvider: "openrouter",
  modelAliases: {},
  modelOverrides: {},
};

async function withTempHome<T>(fn: (home: string, fallback: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "pi-cpa-catalog-"));
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  const fallback = join(home, "models-dev-fallback.json");
  await writeFile(fallback, JSON.stringify({ openai: { models: { fresh: { id: "fresh", name: "Fresh", reasoning: true } } } }));
  try {
    return await fn(home, fallback);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    await rm(home, { recursive: true, force: true });
  }
}

function catalog(fallback: string): ProviderCatalog {
  return new ProviderCatalog({
    config,
    gpt56ContextWindow: "canonical",
    bundledModelsDevPath: fallback,
    backgroundTimeoutMs: 50,
  });
}

test("catalog load ignores malformed source snapshots", async () => {
  await withTempHome(async (_home, fallback) => {
    const path = cpaModelsCachePath(config);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ fetchedAt: Date.now(), data: { id: "not-an-array" } }));

    const snapshot = await catalog(fallback).load();

    assert.deepEqual(snapshot.cpaModels, []);
    assert.equal(snapshot.built.stats.total, 0);
  });
});

test("catalog load is cache-first and performs no network request", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "cached", owned_by: "openai" }], 1234);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("network should not run"); }) as typeof fetch;
    try {
      const snapshot = await catalog(fallback).load();
      assert.deepEqual(snapshot.cpaModels.map((model) => model.id), ["cached"]);
      assert.equal(snapshot.cpaUpdatedAt, 1234);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("loads bundled provider-qualified metadata for first-run fallback matching", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeFile(fallback, JSON.stringify({
      openrouter: {
        models: {
          "minimax/minimax-m3": {
            id: "minimax/minimax-m3",
            name: "MiniMax-M3",
            reasoning: true,
          },
        },
      },
      other: {
        models: {
          "minimax/minimax-m3": { id: "minimax/minimax-m3", reasoning: true },
        },
      },
    }));
    await writeCache(cpaModelsCachePath(config), [{ id: "minimax-m3", owned_by: "ken-team-litellm" }]);

    const snapshot = await catalog(fallback).load();

    assert.equal(snapshot.metadataSource, "bundled");
    assert.equal(snapshot.built.models[0].name, "MiniMax-M3");
    assert.equal(snapshot.built.models[0].reasoning, true);
    assert.equal(snapshot.built.stats.matchMethods["provider-fallback"], 1);
  });
});

test("ignores legacy flat metadata caches and falls back to bundled metadata", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeFile(fallback, JSON.stringify({
      openrouter: {
        models: {
          "minimax/minimax-m3": { id: "minimax/minimax-m3", name: "Bundled MiniMax", reasoning: true },
        },
      },
      other: {
        models: {
          "minimax/minimax-m3": { id: "minimax/minimax-m3", name: "Other MiniMax", reasoning: true },
        },
      },
    }));
    await writeCache(modelsDevCachePath(), {
      "minimax/minimax-m3": { id: "minimax/minimax-m3", name: "Legacy MiniMax", reasoning: true },
    }, 1234);
    await writeCache(cpaModelsCachePath(config), [{ id: "minimax-m3", owned_by: "ken-team-litellm" }]);

    const snapshot = await catalog(fallback).load();

    assert.equal(snapshot.metadataSource, "bundled");
    assert.equal(snapshot.metadataUpdatedAt, undefined);
    assert.equal(snapshot.built.models[0].name, "Bundled MiniMax");
    assert.equal(snapshot.built.stats.matchMethods["provider-fallback"], 1);
  });
});

test("metadata comparison ignores object key order", async () => {
  await withTempHome(async (_home, fallback) => {
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      assert.equal(String(url), "https://models.dev/api.json");
      return new Response(JSON.stringify({
        openai: { models: { fresh: { reasoning: true, name: "Fresh", id: "fresh" } } },
      }), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await instance.refresh("metadata", "manual");
      assert.equal(result.metadata.updated, true);
      assert.equal(result.metadata.changed, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("background refresh updates CPA models while retaining metadata", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "cached", owned_by: "openai" }]);
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url).endsWith("?client_version=pi")) {
        return new Response(JSON.stringify({ models: [{ slug: "fresh", supported_reasoning_levels: [{ effort: "low" }, { effort: "xhigh" }] }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: "fresh", owned_by: "openai" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await instance.refresh("models", "background");
      assert.deepEqual(urls, ["http://cliproxyapi.test/v1beta/models", "http://cliproxyapi.test/v1/models", "http://cliproxyapi.test/v1/models?client_version=pi"]);
      assert.equal(result.models.updated, true);
      assert.equal(result.models.changed, true);
      assert.deepEqual(result.snapshot.cpaModels.map((model) => model.id), ["fresh"]);
      assert.equal(result.snapshot.built.models[0].reasoning, true);
      assert.equal(result.snapshot.built.models[0].thinkingLevelMap?.xhigh, "xhigh");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("snapshot write failure preserves the in-memory CPA snapshot", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "cached", owned_by: "openai" }]);
    const instance = new ProviderCatalog({
      config,
      gpt56ContextWindow: "canonical",
      bundledModelsDevPath: fallback,
      writeSnapshot: async () => { throw new Error("disk full"); },
    });
    await instance.load();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: [{ id: "fresh" }] }), { status: 200 })) as typeof fetch;
    try {
      const result = await instance.refresh("models", "manual");
      assert.match(String(result.models.error), /disk full/);
      assert.equal(result.models.updated, false);
      assert.deepEqual(result.snapshot.cpaModels.map((model) => model.id), ["cached"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("failed background refresh preserves the last-known-good CPA snapshot", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "cached", owned_by: "openai" }]);
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    try {
      const result = await instance.refresh("models", "background");
      assert.match(String(result.models.error), /offline/);
      assert.deepEqual(result.snapshot.cpaModels.map((model) => model.id), ["cached"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("refresh deduplicates concurrent requests", async () => {
  await withTempHome(async (_home, fallback) => {
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (!String(url).includes("?")) fetches += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ data: [{ id: "fresh" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const keyFn = async () => "runtime-key";
      await Promise.all([
        instance.refresh("models", "background", keyFn, new AbortController().signal),
        instance.refresh("models", "background", keyFn, new AbortController().signal),
      ]);
      assert.equal(fetches, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("deduplicated callers can abort without cancelling the shared refresh", async () => {
  await withTempHome(async (_home, fallback) => {
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (!String(url).includes("?")) fetches += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(JSON.stringify({ data: [{ id: "fresh" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const firstController = new AbortController();
      const secondController = new AbortController();
      const reason = new Error("second caller cancelled");
      const keyFn = async () => "runtime-key";
      const first = instance.refresh("models", "background", keyFn, firstController.signal);
      const second = instance.refresh("models", "background", keyFn, secondController.signal);
      secondController.abort(reason);

      await assert.rejects(second, (error) => error === reason);
      const result = await first;
      assert.equal(result.models.updated, true);
      assert.equal(fetches, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("refresh propagates the initiating caller's cancellation reason", async () => {
  await withTempHome(async (_home, fallback) => {
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
      throw new Error("unreachable");
    }) as typeof fetch;
    try {
      const controller = new AbortController();
      const reason = new Error("caller cancelled");
      const refresh = instance.refresh("models", "manual", async () => undefined, controller.signal);
      controller.abort(reason);

      await assert.rejects(refresh, (error) => error === reason);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("refresh reads proxy limits from /v1beta/models and persists them", async () => {
  await withTempHome(async (_home, fallback) => {
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url) === "http://cliproxyapi.test/v1beta/models") {
        return new Response(JSON.stringify({
          models: [{ name: "models/gpt-6.2-sol", inputTokenLimit: 500000, outputTokenLimit: 128000 }],
        }), { status: 200 });
      }
      if (String(url).includes("client_version")) return Response.json({ models: [] });
      assert.equal(String(url), "http://cliproxyapi.test/v1/models");
      return new Response(JSON.stringify({ data: [{ id: "gpt-6.2-sol", owned_by: "openai" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const result = await instance.refresh("models", "manual");
      assert.equal(result.models.error, undefined);
      assert.equal(result.snapshot.built.models[0].contextWindow, 500000);
      assert.equal(result.snapshot.built.models[0].maxTokens, 128000);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const reloaded = await catalog(fallback).load();
    assert.deepEqual(reloaded.cpaLimits, { "gpt-6.2-sol": { contextWindow: 500000, maxTokens: 128000 } });
    assert.equal(reloaded.built.models[0].contextWindow, 500000);
  });
});

test("a failing /v1beta/models keeps discovery working and retains the last proxy limits", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "gpt-6.2-sol", owned_by: "openai" }]);
    await writeCache(cpaModelLimitsCachePath(config), { "gpt-6.2-sol": { contextWindow: 500000 } });
    const instance = catalog(fallback);
    await instance.load();
    const originalFetch = globalThis.fetch;
    const limitsResponses = [
      Response.json({ models: [null, {}] }),
      new Response(null, { status: 503 }),
      new Response("not found", { status: 404, statusText: "Not Found" }),
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
    ];
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/v1beta/models")) return limitsResponses.shift();
      return new Response(JSON.stringify({ data: [{ id: "gpt-6.2-sol", owned_by: "openai" }, { id: "fresh" }] }), { status: 200 });
    }) as typeof fetch;
    try {
      while (limitsResponses.length) {
        const result = await instance.refresh("models", "manual");
        assert.equal(result.models.error, undefined);
        assert.equal(result.models.updated, true);
        assert.deepEqual(result.snapshot.cpaModels.map((model) => model.id), ["fresh", "gpt-6.2-sol"]);
        assert.equal(result.snapshot.built.models[1].contextWindow, 500000);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("caches without a proxy limits snapshot fall back to the Codex table", async () => {
  await withTempHome(async (_home, fallback) => {
    await writeCache(cpaModelsCachePath(config), [{ id: "gpt-6.2-sol", owned_by: "openai" }]);

    const snapshot = await catalog(fallback).load();

    assert.deepEqual(snapshot.cpaLimits, {});
    assert.equal(snapshot.cpaLimitsUpdatedAt, undefined);
    assert.equal(snapshot.built.models[0].contextWindow, 272000);
  });
});

for (const failure of ["unavailable", "empty", "cancelled"]) {
  test(`a primary refresh marked ${failure} leaves proxy limits unchanged on disk and in memory`, async () => {
    await withTempHome(async (_home, fallback) => {
      const previous = { "gpt-6.2-sol": { contextWindow: 500000 } };
      await writeCache(cpaModelsCachePath(config), [{ id: "gpt-6.2-sol" }]);
      await writeCache(cpaModelLimitsCachePath(config), previous, 1111);
      const instance = catalog(fallback);
      await instance.load();
      const original = globalThis.fetch;
      const caller = new AbortController();
      globalThis.fetch = (async (url) => {
        if (String(url).endsWith("/v1beta/models")) {
          return Response.json({ models: [{ name: "models/gpt-6.2-sol", inputTokenLimit: 600000 }] });
        }
        if (failure === "cancelled") caller.abort(new Error("cancelled"));
        return failure === "unavailable" ? new Response(null, { status: 503 }) : Response.json({ data: [] });
      }) as typeof fetch;
      try {
        const pending = instance.refresh("models", "background", undefined, caller.signal);
        if (failure === "cancelled") await assert.rejects(pending, /cancelled/);
        else {
          const result = await pending;
          assert.ok(result.models.error);
          assert.equal(result.models.updated, false);
          assert.equal(result.models.changed, false);
        }
        for (const snapshot of [instance.current(), await catalog(fallback).load()]) {
          assert.deepEqual(snapshot?.cpaLimits, previous);
          assert.equal(snapshot?.cpaLimitsUpdatedAt, 1111);
          assert.equal(snapshot?.built.models[0].contextWindow, 500000);
        }
      } finally {
        globalThis.fetch = original;
      }
    });
  });
}

test("only primary IDs register and route limits outrank client fallback fields across reload", async () => {
  await withTempHome(async (_home, fallback) => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (url) => {
      if (String(url).includes("v1beta")) return Response.json({ models: [
        { name: "models/local", inputTokenLimit: 500000, supportedInputModalities: ["text"] },
        { name: "models/absent", inputTokenLimit: 12345 },
      ] });
      if (String(url).includes("client_version")) return Response.json({ models: [
        { slug: "local", context_window: 900000, max_tokens: 32000, input_modalities: ["image"], supported_reasoning_levels: ["high"] },
        { slug: "absent", context_window: 12345 },
      ] });
      return Response.json({ data: [{ id: "local" }] });
    }) as typeof fetch;
    try {
      const result = await catalog(fallback).refresh("models");
      for (const snapshot of [result.snapshot, await catalog(fallback).load()]) {
        assert.deepEqual(snapshot.built.models.map(model => model.id), ["local"]);
        const [model] = snapshot.built.models;
        assert.equal(model.contextWindow, 500000);
        assert.equal(model.maxTokens, 32000);
        assert.deepEqual(model.input, ["text"]);
        assert.equal(model.thinkingLevelMap?.high, "high");
        assert.equal(model.thinkingLevelMap?.low, null);
      }
    } finally {
      globalThis.fetch = original;
    }
  });
});
