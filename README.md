# pi nube.sh extension

A [pi.dev](https://pi.dev) extension that registers **nube.sh** as a model provider with a live model catalog and correct pricing metadata, so Pi's built-in cost display (footer, `/session`) — including cache-hit accounting — works out of the box.

## What it does

1. **Registers the `nube-sh` provider** (OpenAI-compatible API):
   - Base URL: `https://ai.nube-api.com/v1`
   - Auth: stored `/login` credential, or the `NUBE_SH` environment variable (sent as `Authorization: Bearer <key>`)
   - API: `openai-completions` (Pi's built-in OpenAI Chat Completions streaming, so tool calls, cancellation, and usage accounting are handled by Pi)
2. **Discovers models** via `GET /v1/models` — the model list endpoint is the source of truth, not the pricing endpoint. The catalog is fetched at startup (via the `NUBE_SH` env var when set) and refreshed through the provider's `refreshModels` hook — which Pi runs in the background at interactive startup, when `/model` opens, after `/login`, and on `pi update --models` — using the stored login credential. New models show up without editing this repo.
3. **Fetches pricing** from `GET /v1/models/pricing` and joins it to the model list by name (case-insensitive). Pricing metadata contributes:
   - input / output / cache-read cost per million tokens
   - context window (`public_context_window`)
   - capabilities from `public_tags` (`image` → image input, `reasoning` → thinking support)

   A pricing fetch failure is non-fatal: models are still registered with zero rates.
4. **Cost display is Pi's built-in one** — the footer shows accumulated usage and cost, and `/session` shows token usage and cost for the session. Cache hits are included automatically: Pi prices `usage.cost.cacheRead` from the model's cache-read rate (fetched from the pricing endpoint), and the footer reports cache read/write tokens (`R`/`W`) and the cache-hit rate. No provider-specific cost command is needed.

## Setup

1. Register the API key with Pi's default login flow:

   ```
   /login nube-sh
   ```

   Pi prompts "Enter API key" (secret input) and stores the credential in
   `~/.pi/agent/auth.json`. After login, Pi refreshes the model catalog in the
   background. The stored credential takes precedence over environment variables.

   Alternatively, set the `NUBE_SH` environment variable before starting Pi:

   ```powershell
   $env:NUBE_SH = "sk-..."
   ```

   (This is what a `.env` file in this repo is for — local testing only. The
   extension itself never reads `.env`; it uses Pi's default `/login`
   credential storage.)

2. Load the extension. Either point Pi at this directory:

   ```bash
   pi --extension ./nube-sh
   ```

   or make it a project extension by copying/symlinking the `nube-sh/` directory into `.pi/extensions/`, or list it in settings under `extensions`.

3. Select a `nube.sh` model (e.g. `Agent`, `DeepSeek-V4.1-Flash`, `GLM-5.3`, `Kimi-K3.1-Pro`) and chat. Cost, tokens, and cache-hit stats appear in the footer and via `/session`.

`/logout nube-sh` removes the stored credential.

## API notes (from nube.sh docs)

Source: <https://support.nube.sh/en-us/docs/service-%26-products/39> ("AI API Integration Guide").

- **MaaS/TaaS, usage-based billing.** Platform-owned GPU clusters serving open weights; not a resale of an official API.
- **Same API key works for both protocols**:
  - OpenAI-compatible: `https://ai.nube-api.com/v1` (used by this extension)
  - Anthropic-compatible: `https://ai.nube-api.com` (messages endpoint `/v1/messages`)
- **Model IDs**: copy from the console or `GET /v1/models`. Prefer the routing model `Agent` for everyday work; `deepseek-v4.1-flash` has vision, reasoning, and tools with a 1M-token context. Within a major version the platform applies the latest minor version while the model ID stays the same.
- **Console**: `https://console.nube.sh` → AI Model / API (keys, playground, usage & logs). Keys support per-key budgets and aliases.
- Known OpenAI-compat differences: `reasoning_effort` replaces `thinking: {"type":"enabled"}`, tool streaming is unsupported, multi-turn tool results must follow each tool call, embeddings return 403.

## Endpoints used by this extension

| Endpoint | Purpose | Required? |
|---|---|---|
| `GET https://ai.nube-api.com/v1/models` | Model catalog (source of truth for registered models) | Yes |
| `GET https://ai.nube-api.com/v1/models/pricing` | Pricing, context windows, capability tags (joined by name) | No (best-effort) |
| `POST https://ai.nube-api.com/v1/chat/completions` | Chat completions (handled by Pi's built-in OpenAI API implementation) | Yes (at runtime) |

## Files

- `nube-sh/index.ts` — the extension (provider registration and live catalog)
- `nube-sh/package.json` — extension manifest (`pi.extensions`)
- `.env` — local `NUBE_SH` API key for manual testing only (gitignored; never commit it; the extension does not read it)