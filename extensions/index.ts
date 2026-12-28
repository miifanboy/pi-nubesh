/**
 * nube.sh provider extension for pi
 *
 * Registers the **nube.sh** provider (OpenAI-compatible API at
 * https://ai.nube-api.com/v1) with a live model catalog.
 *
 * Cost is shown by Pi's built-in usage display (footer and /session), which
 * prices cache hits from the cache-read rates fetched from the pricing
 * endpoint; no provider-specific cost command is needed.
 *
 * - Model catalog: GET /v1/models (source of truth for available models)
 * - Pricing:       GET /v1/models/pricing (joined by model name, case-insensitive)
 * - API key:       default Pi auth — `/login nube-sh` stores the key in
 *                  auth.json; the NUBE_SH environment variable is also honored.
 *
 * The catalog is fetched on extension load (startup) and refreshed through
 * refreshModels so new models appear without editing this file.
 */

import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";

// =============================================================================
// Constants
// =============================================================================

const PROVIDER_ID = "nube-sh";
const PROVIDER_NAME = "nube.sh";
const BASE_URL = "https://ai.nube-api.com/v1";
const API_KEY_ENV = "NUBE_SH";
const FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_CONTEXT_WINDOW = 131_072;
const DEFAULT_MAX_TOKENS = 8_192;

// =============================================================================
// API response shapes
// =============================================================================

interface NubeModelEntry {
	id: string;
	mode?: string;
	max_input_tokens?: number;
	max_output_tokens?: number;
}

interface NubePricingEntry {
	model_name: string;
	input_cost_per_million_tokens: number;
	output_cost_per_million_tokens: number;
	cache_read_cost_per_million_tokens?: number;
	public_tags?: string[];
	public_context_window?: number;
	description?: string;
}

// =============================================================================
// Catalog fetch: models joined with pricing
// =============================================================================

async function fetchJson<T>(url: string, apiKey: string | undefined, signal: AbortSignal): Promise<T> {
	const response = await fetch(url, {
		headers: { accept: "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
		signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
	});
	if (!response.ok) throw new Error(`${url} failed: ${response.status} ${response.statusText}`);
	return (await response.json()) as T;
}

/**
 * Build the provider model catalog. GET /v1/models is the source of truth for
 * available models; GET /v1/models/pricing only contributes pricing metadata
 * (joined case-insensitively by model name). A pricing failure is non-fatal:
 * models are still registered, with zero cost rates.
 */
async function buildCatalog(
	apiKey: string | undefined,
	baseUrl: string,
	signal: AbortSignal,
): Promise<ProviderModelConfig[]> {
	const modelsBody = await fetchJson<{ data: NubeModelEntry[] }>(`${baseUrl}/models`, apiKey, signal);
	if (!Array.isArray(modelsBody?.data)) throw new Error("Invalid /v1/models response");

	// Pricing is best-effort metadata, never the model source.
	let pricingByName = new Map<string, NubePricingEntry>();
	try {
		const pricingBody = await fetchJson<{ data?: { models?: NubePricingEntry[] } }>(
			`${baseUrl}/models/pricing`,
			apiKey,
			signal,
		);
		for (const entry of pricingBody?.data?.models ?? []) {
			if (entry?.model_name) pricingByName.set(entry.model_name.toLowerCase(), entry);
		}
	} catch {
		pricingByName = new Map();
	}

	// Deduplicate case-variant aliases (the API lists e.g. "Agent" and "agent"),
	// keeping the first occurrence and its original casing.
	const seen = new Set<string>();
	const models: ProviderModelConfig[] = [];
	for (const entry of modelsBody.data) {
		if (!entry?.id || entry.mode && entry.mode !== "chat") continue;
		const dedupeKey = entry.id.toLowerCase();
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);

		const pricing = pricingByName.get(dedupeKey);
		const tags = pricing?.public_tags ?? [];
		models.push({
			type: "chat",
			id: entry.id,
			name: pricing?.model_name ?? entry.id,
			reasoning: tags.includes("reasoning"),
			input: tags.includes("image") ? ["text", "image"] : ["text"],
			cost: {
				input: pricing?.input_cost_per_million_tokens ?? 0,
				output: pricing?.output_cost_per_million_tokens ?? 0,
				cacheRead: pricing?.cache_read_cost_per_million_tokens ?? 0,
				cacheWrite: 0,
			},
			contextWindow: pricing?.public_context_window ?? entry.max_input_tokens ?? DEFAULT_CONTEXT_WINDOW,
			maxTokens: entry.max_output_tokens ?? DEFAULT_MAX_TOKENS,
		});
	}
	return models;
}

// =============================================================================
// Extension entry point
// =============================================================================

export default async function (pi: ExtensionAPI) {
	// Fetch the catalog at startup when the NUBE_SH environment variable is set.
	// When the key comes from `/login nube-sh` (stored in auth.json), Pi runs a
	// background catalog refresh at startup and after /login, which populates
	// the catalog through refreshModels with the stored credential.
	let catalog: ProviderModelConfig[] = [];
	const startupKey = process.env[API_KEY_ENV];
	if (startupKey) {
		try {
			catalog = await buildCatalog(startupKey, BASE_URL, AbortSignal.timeout(FETCH_TIMEOUT_MS));
		} catch {
			// Startup fetch failed: register the provider anyway; refreshModels retries.
			console.warn(`[nube-sh] initial model catalog fetch failed; will retry on refresh`);
		}
	}

	pi.registerProvider(PROVIDER_ID, {
		name: PROVIDER_NAME,
		baseUrl: BASE_URL,
		apiKey: `$${API_KEY_ENV}`,
		api: "openai-completions",
		// Initial catalog (empty if startup fetch failed; refreshModels fixes it).
		models: catalog,
		// Refresh the live catalog on demand (e.g. pi model refresh) and at
		// startup initialization when the network is allowed. Uses the stored
		// /login credential when present, falling back to NUBE_SH from env.
		async refreshModels(context) {
			const credential = context.credential;
			const key =
				credential && "key" in credential && credential.key
					? credential.key
					: process.env[API_KEY_ENV];
			const baseUrl = context.baseUrl ?? BASE_URL;
			try {
				const models = await buildCatalog(key, baseUrl, context.signal);
				if (models.length > 0) return models;
			} catch {
				// Keep the previously known catalog if the refresh fails.
			}
			return catalog;
		},
	});
}

