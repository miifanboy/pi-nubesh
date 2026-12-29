# pi-nubesh

[![npm version](https://img.shields.io/npm/v/pi-nubesh.svg)](https://www.npmjs.com/package/pi-nubesh)
[![pi-package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages)

The **nube.sh** provider for [pi.dev](https://pi.dev). Install it once and nube.sh models show up in Pi's model picker — with live model discovery, accurate cost tracking, and a price list command.

## Features

- **One-command setup** — adds `nube.sh` as a Pi provider via `/login nube-sh`.
- **Live model catalog** — models are fetched from `GET /v1/models` at startup and refreshed automatically (startup, opening `/model`, after login), so new models appear without updating the package.
- **Accurate pricing** — rates are joined from `GET /v1/models/pricing` (input / output / cache-read per million tokens, context windows, vision and reasoning capabilities).
- **Cost display with cache hits** — Pi's built-in footer and `/session` show cost and token usage, with cached prompt tokens priced at the cache-read rate. No extra commands needed.
- **`/nube-cost`** — see every nube.sh model with its current prices: context window and input/output/cache-read rates in USD per 1M tokens, fetched live.
- **Standard auth** — your key is stored by Pi's `/login` flow in `auth.json` (or use the `NUBE_SH` environment variable).
- **OpenAI-compatible streaming** — uses Pi's built-in implementation, so tool calling, cancellation, and usage accounting all work.

## Install

```bash
pi install npm:pi-nubesh
```

Or try it once without installing:

```bash
pi -e npm:pi-nubesh
```

## Tutorial

1. **Install** the package (command above), then start `pi`.
2. **Log in**: run `/login nube-sh` and paste your API key (create one at [console.nube.sh](https://console.nube.sh) → AI Model / API → Key management). Pi stores it securely in `auth.json`.
3. **Pick a model**: run `/model` and choose a `nube-sh` model. Not sure which? Pick `Agent` — nube.sh's smart-routing model. Other popular options: `DeepSeek-V4.1-Flash` (vision + tools, 1M context), `GLM-5.3`, `Kimi-K3.1-Pro`.
4. **Chat**. The footer shows your accumulated cost and token usage as you go; `/session` shows the full breakdown. Cache hits (repeated prompt prefixes) are priced at the discounted cache-read rate automatically.
5. **Compare prices**: run `/nube-cost` to list all available nube.sh models with their current per-million-token prices.

## Configuration

| Option | How |
|---|---|
| API key (recommended) | `/login nube-sh` — stored in `~/.pi/agent/auth.json` |
| API key (env / CI) | set `NUBE_SH` before starting Pi |
| Log out | `/logout nube-sh` |

## Notes

- Base URL: `https://ai.nube-api.com/v1` (OpenAI-compatible). nube.sh also offers an Anthropic-compatible endpoint at `https://ai.nube-api.com` — this package uses the OpenAI one.
- Pricing fetch failures are non-fatal: models still register (with zero rates) and pricing is retried on the next refresh.
- See the [nube.sh API guide](https://support.nube.sh/en-us/docs/service-%26-products/39) for model IDs, limits, and billing details.

## Disclaimer

This project is **not affiliated with, endorsed by, or maintained by nube.sh**. "nube.sh" and related names are used descriptively to identify the provider this package integrates with; all trademarks belong to their respective owners.

The author is **not responsible for any issues arising from the nube.sh service** — availability, pricing changes, model availability, billing, account problems, or data handling. Use of the nube.sh API is governed by nube.sh's own terms and privacy policies. This software is provided "as is", without warranty of any kind.

## License

MIT