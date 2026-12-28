/**
 * nube.sh provider extension for pi
 *
 * Registers the "nube-sh" provider (OpenAI-compatible API at
 * https://ai.nube-api.com/v1) and shows the accumulated session cost,
 * including cache-hit (cached prompt tokens) accounting.
 *
 * - Model catalog: GET /v1/models (source of truth for available models)
 * - Pricing:       GET /v1/models/pricing (joined by model name, case-insensitive)
 * - API key:       NUBE_SH environment variable (also read from a .env file)
 *
 * The catalog is fetched on extension load (startup) and refreshed through
 * refreshModels so new models appear without editing this file.
 */

import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
const WIDGET_KEY = "nube-sh-cost";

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
// API key resolution
// =============================================================================

/** Parse NUBE_SH from a .env file (KEY=VALUE lines, # comments). */
function parseDotEnv(path: string): string | undefined {
	try {
		const text = readFileSync(path, "utf8");
		for (const line of text.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const match = /^(?:export\s+)?NUBE_SH\s*=\s*(.*)$/.exec(trimmed);
			if (match) {
				const value = match[1].trim().replace(/^["'](.*)["']$/, "$1");
				if (value) return value;
			}
		}
	} catch {
		// File missing or unreadable: ignore, other candidates may work.
	}
	return undefined;
}

/**
 * Make sure NUBE_SH is in process.env so that both the "$NUBE_SH" apiKey
 * interpolation and the catalog fetches work. Falls back to a .env file in
 * the cwd, the extension directory, or the parent of the extension directory.
 */
function ensureApiKey(): string | undefined {
	const fromEnv = process.env[API_KEY_ENV];
	if (fromEnv) return fromEnv;
	const extensionDir = dirname(fileURLToPath(import.meta.url));
	const candidates = [process.cwd(), extensionDir, dirname(extensionDir)];
	for (const dir of candidates) {
		const key = parseDotEnv(join(dir, ".env"));
		if (key) {
			process.env[API_KEY_ENV] = key;
			return key;
		}
	}
	return undefined;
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
// Cost tracking
// =============================================================================

interface CostAccumulator {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	costInput: number;
	costOutput: number;
	costCacheRead: number;
	costCacheWrite: number;
	total: number;
}

interface ModelStats extends CostAccumulator {
	label: string;
}

function emptyAccumulator(): CostAccumulator {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		costInput: 0,
		costOutput: 0,
		costCacheRead: 0,
		costCacheWrite: 0,
		total: 0,
	};
}

function addUsage(acc: CostAccumulator, usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } }): void {
	acc.input += usage.input;
	acc.output += usage.output;
	acc.cacheRead += usage.cacheRead;
	acc.cacheWrite += usage.cacheWrite;
	acc.costInput += usage.cost.input;
	acc.costOutput += usage.cost.output;
	acc.costCacheRead += usage.cost.cacheRead;
	acc.costCacheWrite += usage.cost.cacheWrite;
	acc.total += usage.cost.total;
}

function formatUsd(value: number): string {
	if (value === 0) return "$0.00";
	if (value < 0.0001) return `$${value.toExponential(2)}`;
	return `$${value.toFixed(value < 0.01 ? 6 : 4)}`;
}

function formatTokens(value: number): string {
	return value.toLocaleString("en-US");
}

// =============================================================================
// Extension entry point
// =============================================================================

export default async function (pi: ExtensionAPI) {
	ensureApiKey();

	// Fetch the catalog at startup so startup model selection sees real models.
	let catalog: ProviderModelConfig[] = [];
	try {
		catalog = await buildCatalog(process.env[API_KEY_ENV], BASE_URL, AbortSignal.timeout(FETCH_TIMEOUT_MS));
	} catch {
		// Startup fetch failed (offline or missing key): register the provider
		// anyway; refreshModels retries on later model refreshes.
		console.warn(`[nube-sh] initial model catalog fetch failed; will retry on refresh`);
	}

	pi.registerProvider(PROVIDER_ID, {
		name: PROVIDER_NAME,
		baseUrl: BASE_URL,
		apiKey: `$${API_KEY_ENV}`,
		api: "openai-completions",
		// Initial catalog (empty if startup fetch failed; refreshModels fixes it).
		models: catalog,
		// Refresh the live catalog on demand (e.g. pi model refresh) and at
		// startup initialization when the network is allowed.
		async refreshModels(context) {
			const credential = context.credential;
			const key = credential && "key" in credential ? credential.key : process.env[API_KEY_ENV];
			const baseUrl = context.baseUrl ?? BASE_URL;
			try {
				const models = await buildCatalog(key, baseUrl, context.signal);
				if (models.length > 0) return models;
			} catch (error) {
				// Keep the previously known catalog if the refresh fails.
			}
			return catalog;
		},
	});

	// ---- session cost tracking -------------------------------------------------

	const totals = emptyAccumulator();
	const byModel = new Map<string, ModelStats>();
	let lastMessageCost: { label: string; usage: CostAccumulator } | undefined;

	function renderStatus(ctx: { ui: { setStatus: (key: string, text: string | undefined) => void } }): void {
		if (totals.total === 0 && totals.input === 0 && totals.output === 0) {
			ctx.ui.setStatus(WIDGET_KEY, undefined);
			return;
		}
		const cacheNote =
			totals.cacheRead > 0 || totals.cacheWrite > 0
				? ` | cache r ${formatTokens(totals.cacheRead)} (${formatUsd(totals.costCacheRead)})`
				: "";
		ctx.ui.setStatus(
			WIDGET_KEY,
			`nube.sh ${formatUsd(totals.total)}${cacheNote}`,
		);
	}

	function recordMessage(message: unknown): void {
		if (!message || typeof message !== "object") return;
		const msg = message as { role?: string; provider?: string; model?: string; usage?: Parameters<typeof addUsage>[1] };
		if (msg.role !== "assistant" || !msg.usage?.cost) return;
		addUsage(totals, msg.usage);
		const label = `${msg.provider ?? "?"}/${msg.model ?? "?"}`;
		let stats = byModel.get(label);
		if (!stats) {
			stats = { label, ...emptyAccumulator() };
			byModel.set(label, stats);
		}
		addUsage(stats, msg.usage);
		lastMessageCost = { label, usage: { ...emptyAccumulator(), ...pickUsage(msg.usage) } };
	}

	function pickUsage(usage: Parameters<typeof addUsage>[1]): CostAccumulator {
		return {
			input: usage.input,
			output: usage.output,
			cacheRead: usage.cacheRead,
			cacheWrite: usage.cacheWrite,
			costInput: usage.cost.input,
			costOutput: usage.cost.output,
			costCacheRead: usage.cost.cacheRead,
			costCacheWrite: usage.cost.cacheWrite,
			total: usage.cost.total,
		};
	}

	pi.on("session_start", async (_event, ctx) => {
		// Reset and rebuild from the session branch (survives resume/reload).
		for (const key of Object.keys(totals) as (keyof CostAccumulator)[]) totals[key] = 0;
		byModel.clear();
		lastMessageCost = undefined;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "message") recordMessage(entry.message);
		}
		renderStatus(ctx);
	});

	pi.on("message_end", async (event, ctx) => {
		recordMessage(event.message);
		renderStatus(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		ctx.ui.setStatus(WIDGET_KEY, undefined);
	});

	// ---- /cost command ---------------------------------------------------------

	pi.registerCommand("nube-cost", {
		description: "Show accumulated session cost (tokens, cost, and cache-hit breakdown)",
		async handler(_args, ctx) {
			const lines: string[] = [];
			lines.push(`Session cost (${PROVIDER_NAME})`);
			lines.push("");
			if (byModel.size === 0) {
				lines.push("No usage recorded yet.");
			} else {
				for (const stats of byModel.values()) {
					lines.push(`${stats.label}`);
					lines.push(
						`  tokens: in ${formatTokens(stats.input)} | out ${formatTokens(stats.output)} | cache read ${formatTokens(stats.cacheRead)} | cache write ${formatTokens(stats.cacheWrite)}`,
					);
					lines.push(
						`  cost:   ${formatUsd(stats.costInput)} in | ${formatUsd(stats.costOutput)} out | ${formatUsd(stats.costCacheRead)} cache read${stats.cacheWrite > 0 ? ` | ${formatUsd(stats.costCacheWrite)} cache write` : ""}`,
					);
					lines.push(`  total:  ${formatUsd(stats.total)}`);
					lines.push("");
				}
				lines.push(
					`TOTAL  ${formatUsd(totals.total)}  (${formatTokens(totals.input + totals.output + totals.cacheRead + totals.cacheWrite)} tokens)`,
				);
				lines.push(
					`  in ${formatUsd(totals.costInput)} | out ${formatUsd(totals.costOutput)} | cache read ${formatUsd(totals.costCacheRead)} | cache write ${formatUsd(totals.costCacheWrite)}`,
				);
				if (totals.cacheRead > 0) {
					lines.push(`  cache-hit tokens served: ${formatTokens(totals.cacheRead)}`);
				}
			}
			if (lastMessageCost) {
				const last = lastMessageCost.usage;
				lines.push("");
				lines.push(
					`Last response (${lastMessageCost.label}): ${formatUsd(last.total)} (cache read ${formatTokens(last.cacheRead)} tokens, ${formatUsd(last.costCacheRead)})`,
				);
			}
			if (ctx.hasUI) {
				ctx.ui.notify(lines.join("\n"), "info");
			} else {
				console.log(lines.join("\n"));
			}
		},
	});
}