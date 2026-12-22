# pi-cliproxyapi-provider

`pi-cliproxyapi-provider` registers one [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) instance as a pi model provider. It discovers models from CLIProxyAPI's OpenAI-compatible `/v1/models` endpoint, reads each model's context window, output limit, and image support from CLIProxyAPI's Gemini-format `/v1beta/models` endpoint, and fills in the rest with provider-specific metadata from [models.dev](https://models.dev/). Mixed catalogs use OpenAI Completions by default, while Codex GPT models (`gpt-5.3-codex` and later, including GPT-6) use the Responses API so pi can read their usage data, and Claude models use the Anthropic Messages API so signed thinking blocks and per-turn thinking effort survive a multi-turn conversation. Canonical `/v1/models` owners such as `openai` select the matching provider metadata; aliases can override that selection when a proxy routes billing differently.

## Install

Requires Pi 0.87.0 or later. Pi 0.86 kept tool declarations in transcript system messages and could drop them after a context handler or compaction, leaving the model without built-in tools. Pi 0.87.0 restores the full tool state ([#9846](https://github.com/earendil-works/pi/pull/9846)).

Install from npm:

```bash
pi install npm:pi-cliproxyapi-provider
```

Or install from GitHub:

```bash
pi install git:github.com/0xRichardH/pi-cliproxyapi-provider@master
```

You can omit `@master`, but pinning a branch, tag, or commit makes Git installs reproducible:

```bash
pi install git:github.com/0xRichardH/pi-cliproxyapi-provider@a28f326
```

Restart pi after installing, then run:

```text
/cliproxyapi config
/login cpa
/model
```

## Install for local testing

From this repository:

```bash
pi -e .
```

List models without installing:

```bash
CLIPROXYAPI_BASE_URL=http://localhost:8317/v1 \
CLIPROXYAPI_API_KEY=your-key \
pi -e . --list-models cpa
```

## Configure

Run the interactive command:

```text
/cliproxyapi config
```

It writes global connection/auth config to:

```text
~/.pi/agent/pi-cliproxyapi-provider/config.json
```

Environment variables override config:

```text
CLIPROXYAPI_BASE_URL
CLIPROXYAPI_PROVIDER_NAME
CLIPROXYAPI_AUTH_REQUIRED
CLIPROXYAPI_AUTH_HEADER
CLIPROXYAPI_MODELS_DEV_ENABLED
CLIPROXYAPI_METADATA_FALLBACK_PROVIDER
```

Set `CLIPROXYAPI_METADATA_FALLBACK_PROVIDER=none` to disable unresolved-model metadata fallback.

Project config supports `metadataFallbackProvider`, metadata aliases, grammar tool routes, and bounded per-model overrides. Set `metadataFallbackProvider` to `null` or `"none"` to disable fallback. Connection and auth settings such as `baseUrl`, `providerName`, `authRequired`, `authHeader`, and `headers` must be set in global config or environment variables.

### Model limits from CLIProxyAPI

During discovery the provider also calls `GET <root>/v1beta/models`, where `<root>` is the base URL without `/v1`. It sends the same headers and API key as `/v1/models`. Discovery follows redirects only within the configured origin. It uses these fields for IDs in the accepted model list.

| CLIProxyAPI field | Pi model field |
| --- | --- |
| `inputTokenLimit` | `contextWindow` |
| `outputTokenLimit` | `maxTokens` |
| `supportedInputModalities` | `input` (`text` and `image` when it lists `image`, otherwise `text`) |

Explicit `modelOverrides` take priority. Proxy limits take precedence over models.dev and Pi defaults, subject to the canonical caps below. Only positive integers are used. If the request fails or the response is not a valid model list, discovery still succeeds and the provider keeps the last limits it read.

### Codex GPT context window

When CLIProxyAPI reports no context window for a model, the provider advertises a conservative context window for the models CLIProxyAPI serves from Codex OAuth credentials, so compaction behavior matches Pi's native definitions and no assumption is made that every CLIProxyAPI route enables the provider's full long-context limit:

| Models | Default context window |
| --- | --- |
| `gpt-5.3-codex-spark` | `128000` |
| `gpt-5.4`, `gpt-5.5`, `gpt-5.6`, `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra` | `272000` |
| Other GPT-6 models | `272000` fallback |
| `gpt-5.6-cyber` | `400000` |
| `gpt-6.1-sol`, `gpt-6.1-terra` | `500000` |
| `gpt-5.3-codex`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5.4-pro`, `gpt-5.5-pro` | models.dev limit |

These values mirror Pi's native `openai` and `openai-codex` catalogs.

To opt into the full context limit reported by models.dev (currently `1050000` tokens for the OpenAI Codex GPT models), add this package-specific setting to global `~/.pi/agent/settings.json`:

```json
{
  "pi-cliproxyapi-provider": {
    "gpt56ContextWindow": "full"
  }
}
```

The same setting can be placed in project `.pi/settings.json`; project settings override global settings. Supported values are:

- `"canonical"` (default) keeps the explicit Codex caps in the table and honors smaller route limits.
- `"full"` uses the reported route limit, falling back to models.dev when the route omits it.

The generic GPT-6 fallback of `272000` applies only when the route omits its limit. For example, a `gpt-6.2-sol` route reporting `500000` uses that window in either mode.

Use `"full"` only when the selected CLIProxyAPI route and upstream account actually support that limit. Requests above `272000` input tokens also use the higher models.dev context-pricing tier where one is defined.

### Model and display configuration

Run `/cliproxyapi config` in Pi TUI mode to edit every package-level `settings.json` value. The tabbed panel has `Connection`, `Models`, and `Display` sections; it controls the Codex GPT context-window mode and whether the model selector shows the published strict tool-schema capability.

```json
{
  "pi-cliproxyapi-provider": {
    "gpt56ContextWindow": "canonical",
    "showStrictMode": false
  }
}
```

`showStrictMode` defaults to `false` because the selector stays compact for normal use. Enable it when diagnosing tool-schema behavior; model details always show `Strict tool schema` explicitly. Saving through `/cliproxyapi config` reloads Pi. Select `Connection` to open the endpoint and authentication editor.

## Thinking levels

Pi offers `xhigh` and `max` only when a model publishes a `thinkingLevelMap`, and hides every level that the map sets to `null`.

During model discovery, the provider fetches `GET <baseUrl>/models` for available IDs and owners, and sends a best-effort `GET <baseUrl>/models?client_version=pi` request for CLIProxyAPI's per-model capabilities. A failed or timed-out capability request keeps the models already discovered. Cancelling the caller still aborts discovery. When the response includes `supported_reasoning_levels` with at least one Pi effort level (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`), the provider sets `reasoning: true` and builds `thinkingLevelMap` directly from that list: `off` maps to `"none"` when `"none"` is listed and `null` otherwise, listed Pi efforts map to themselves, and unlisted Pi efforts map to `null`. A list whose only recognized level is `none` sets `reasoning: false` and maps every Pi effort to `null`. Family maps and models.dev maps do not apply. Unmatched models (such as fixed-effort aliases or custom routes) also use the gateway's `context_window` (falling back to `max_context_window`), `max_tokens`, and `input_modalities` instead of the `128000` / `16384` / text-only defaults, while models.dev continues supplying pricing, aliases, and matched limits.

When a gateway does not expose `supported_reasoning_levels` (or returns an empty list for budget-only models):

- Claude and Gemini models derive `thinkingLevelMap` from models.dev `reasoning_options`, preferring the canonical entry named by `canonical_model_id`. An effort-only entry maps `off` to `null`; an entry with a `toggle` or `budget_tokens` option leaves `off` available; a budget-only entry leaves the map unset and keeps Pi's default budget mapping.
- GPT-5.3 Codex, GPT-5.4, GPT-5.5, GPT-5.6, and GPT-6 keep their hand-written maps, mirroring Pi's native `openai` catalog.

## Authenticate

Use pi's normal API-key login flow:

```text
/login cpa
```

If you changed the provider name, use that name instead:

```text
/login 0xdev
```

For non-interactive runs, optionally set `apiKey` in the global CPA config to a Pi credential expression. The command must be one of `bw get`, `op read`, `cat`, `secret-tool lookup`, `gpg --decrypt` (`-d`), `pass show`, or `security find-generic-password` (`find-internet-password`), for example `"apiKey": "!cat ~/.config/cpa-key"` or `"apiKey": "!op read op://Private/CLIProxyAPI/credential"`. Pi resolves the expression; saved or runtime credentials take precedence. Project config cannot set this field. When omitted, the legacy environment variable below is used. With `authRequired: false`, the configured expression is not used. Shell operators, other executables, and other subcommands are rejected when the config loads.

Keep secrets out of the command text. Pi includes the command verbatim in resolver errors, so a command that embeds a token can leak it into logs and notifications. Read the key from a file or a credential manager instead.

Alternatively, set:

```bash
export CLIPROXYAPI_API_KEY=your-key
```

## Commands

```text
/cliproxyapi config             # interactive setup
/cliproxyapi status             # show snapshots, capabilities, and enrichment counts
/cliproxyapi refresh            # refresh models and metadata, then update pi immediately
/cliproxyapi refresh models     # refresh CLIProxyAPI availability only
/cliproxyapi refresh metadata   # refresh models.dev metadata only
/cliproxyapi aliases            # show unmatched model IDs for metadata aliases
/cliproxyapi models             # inspect effective model settings and set bounded overrides
/cliproxyapi config             # tabbed connection, model, and display configuration
/cliproxyapi config connection  # open endpoint and authentication editor
```

## Metadata aliases

Aliases affect metadata only. The package still sends the original CLIProxyAPI model ID to the proxy.

When `/v1/models` reports a canonical owner such as `openai`, the package uses that provider's metadata even if models.dev lists the model under several providers. Noncanonical owners can embed a provider hint, so `feedmob-opencode-go` resolves to `opencode-go` when that provider publishes the model. If ownership is still unresolved, the package uses OpenRouter metadata by default when there is exactly one matching OpenRouter entry. Set `metadataFallbackProvider` to another models.dev provider ID, or to `null`/`"none"` to disable this fallback. Legacy metadata caches without source-provider identity are ignored in favor of the bundled provider-qualified catalog until metadata is refreshed. Add an alias when CLIProxyAPI's reported owner or fallback does not match the provider whose limits and pricing apply to your setup.

Add global aliases to:

```text
~/.pi/agent/pi-cliproxyapi-provider/config.json
```

Add project aliases manually to:

```text
.pi/pi-cliproxyapi-provider/config.json
```

Project config reads `metadataFallbackProvider`, `modelAliases`, `modelOverrides`, and `grammarToolModels`. Other fields are ignored. A project `grammarToolModels` list replaces the global list.

```json
{
  "metadataFallbackProvider": "openrouter",
  "modelAliases": {
    "claude-opus-4-6-thinking": "anthropic/claude-opus-4-6",
    "gpt-5.6-sol": "openai/gpt-5.6-sol"
  },
  "modelOverrides": {
    "gpt-5.6-sol": {
      "contextWindow": 512000,
      "maxTokens": 32768
    }
  },
  "grammarToolModels": ["gpt-6.3-astra"]
}
```

## Model inspector and overrides

Run `/cliproxyapi models` in Pi TUI mode to inspect the models in the current CPA snapshot. The selector shows the effective API, reasoning mode, and context window. The detail view also shows input modalities, cost, thinking levels, and the compatibility values that Pi will publish.

Only `reasoning`, `contextWindow`, and `maxTokens` are editable. Values are constrained to safe presets; choose `auto` to remove an override and restore the derived value after reload. API routing and compatibility stay provider-owned: Codex GPT models remain on `openai-responses` and Claude models on `anthropic-messages`, while the CLIProxyAPI workaround publishes `supportsStrictMode: false`.

Pi uses function tools by default. To send grammar-constrained custom tools, list exact CLIProxyAPI route IDs in `grammarToolModels` in global or project config. Enable only Responses routes that accept custom calls, streamed arguments and tool results. The provider checks the ID sent to the proxy, so metadata targets and prefixes do not grant support to aliases. Chat and Anthropic routes ignore the list. An empty project list clears the global selection.

For CPA Responses requests, the extension also applies the Codex-compatible function-tool wire contract used by `pi-codex-conversion`: each function tool explicitly carries `strict: null`. This preserves optional tool arguments such as `interactive_shell.listBackground` without replacing CPA authentication, transport, discovery, or streaming with the ChatGPT-backed `openai-codex-responses` provider.

Saving writes the project config and reloads Pi. Project overrides take precedence over global overrides field by field; choose `auto` to remove an override.

## Snapshots and startup

```text
CPA /v1/models:      local snapshot at startup, then a background refresh
CPA /v1beta/models:  model limits, refreshed together with /v1/models
models.dev metadata: persistent local snapshot, refreshed manually
```

Snapshots live under:

```text
~/.cache/pi-cliproxyapi-provider/
```

Startup registers the provider immediately from the last-known-good local snapshots. It then refreshes CLIProxyAPI availability in the background with a short timeout and updates the provider dynamically if the model list changed. On a first run, Pi registers a placeholder until background discovery succeeds. Startup never fetches `models.dev`; it uses the persistent local metadata snapshot or `data/models-dev-fallback.json` when no snapshot exists.

Manual refreshes update the running provider immediately; `/reload` is not required. Failed refreshes retain the last-known-good data independently for each source.

A scheduled GitHub Actions workflow checks the bundled fallback catalog daily. When it changes, the workflow validates the package, bumps the patch version, commits the update, and starts the normal release workflow. Maintainers can also update the catalog locally with:

```bash
npm run update:models-dev
```

## Test

```bash
npm test
```

## Release

Changing the `package.json` version on `master` automatically creates a matching Git tag and GitHub Release, generates release notes, and publishes the package to npm. Changed daily models.dev catalogs also produce automatic patch releases through the same workflow. See [RELEASING.md](RELEASING.md) for authentication, versioning, verification, and troubleshooting.
