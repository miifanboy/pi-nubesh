# Changelog

All notable changes to this project are documented in this file.

## [0.2.1] - 2026-12-29

### Added

- Disclaimer in the README: this project is not affiliated with nube.sh and the author is not responsible for any issues arising from the nube.sh service.

[0.2.1]: https://github.com/miifanboy/pi-nubesh/releases/tag/v0.2.1

## [0.2.0] - 2026-12-29

### Added

- `/nube-cost` command: lists every available nube.sh model with its current prices (context window, input/output/cache-read rates in USD per 1M tokens). Fetches the live catalog from `GET /v1/models` + `GET /v1/models/pricing` using the stored `/login` credential (or `NUBE_SH`).
- npm badge linking to the package page in the README.

[0.2.0]: https://github.com/miifanboy/pi-nubesh/releases/tag/v0.2.0

## [0.1.0] - 2026-12-29

### Added

- Initial release as a pi package (`pi-nubesh`).
- `nube-sh` provider registration for the OpenAI-compatible API at `https://ai.nube-api.com/v1`.
- Live model catalog discovered from `GET /v1/models` on start and refreshed via `refreshModels` (startup, `/model`, after `/login`, `pi update --models`).
- Pricing metadata (input/output/cache-read rates, context windows, vision/reasoning tags) joined from `GET /v1/models/pricing`, enabling Pi's built-in cost display with cache-hit accounting.
- Default Pi authentication: `/login nube-sh` (stored in `auth.json`) or the `NUBE_SH` environment variable.

[0.1.0]: https://github.com/miifanboy/pi-nubesh/releases/tag/v0.1.0