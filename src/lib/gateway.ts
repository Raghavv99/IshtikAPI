import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { dbAll, dbGet, dbRun } from "@/lib/db";
import { decrypt, hashToken } from "@/lib/crypto";
import { getAppUrl } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { z } from "zod";
import {
  anthropicToGemini,
  anthropicToOpenAI,
  anthropicToOpenAIResponse,
  assertSafeProviderDestination,
  geminiToAnthropicResponse,
  openAIToAnthropic,
  openAIToAnthropicResponse,
  providerBaseUrl,
} from "@/lib/router";
import { geminiStreamToAnthropic, openAIStreamToAnthropic } from "@/lib/anthropic-stream";

type ApiKeyRow = { id: string; user_id: string; status: string; rate_limit: number | null; spend_limit: number | null };
type RouteRow = { id: string; alias: string; target_model: string; fallback_model: string | null; provider_id: string; fallback_provider_id: string | null };
type ProviderRow = { id: string; name: string; kind: string; base_url: string | null; encrypted_key: string; enabled: number };
type Usage = { input_tokens: number; output_tokens: number };

const anthropicRequestSchema = z.object({
  model: z.string().min(1).max(256),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.union([z.string(), z.array(z.unknown())]),
  }).passthrough()).min(1),
  max_tokens: z.number().int().positive(),
  stream: z.boolean().optional(),
}).passthrough();

const openAIRequestSchema = z.object({
  model: z.string().min(1).max(256),
  messages: z.array(z.object({
    role: z.enum(["system", "developer", "user", "assistant", "tool", "function"]),
    content: z.union([z.string(), z.array(z.unknown())]).nullable().optional(),
  }).passthrough()).min(1),
  stream: z.boolean().optional(),
}).passthrough();

const prices: Record<string, [number, number]> = {
  "gpt-4o": [2.5, 10], "gpt-4o-mini": [0.15, 0.6],
  "claude-3-7-sonnet": [3, 15], "claude-sonnet-4": [3, 15], "claude-sonnet-4-5": [3, 15],
  "claude-3-5-sonnet": [3, 15], "claude-3-5-haiku": [0.8, 4],
  "gemini-2.5-pro": [1.25, 10], "gemini-2.5-flash": [0.3, 2.5],
};

function scheduleBackground(promise: Promise<unknown>): void {
  const safe = promise.catch((error) => console.error("Background usage log failed", error));
  try {
    const context = getCloudflareContext();
    context?.ctx?.waitUntil?.(safe);
  } catch {
    // Running outside synchronous Cloudflare context; safe promise still runs.
  }
}

function costFor(model: string, usage: Usage): number {
  const rateKey = Object.keys(prices).sort((a, b) => b.length - a.length).find((key) => model.toLowerCase().includes(key));
  if (!rateKey) return 0;
  const [input, output] = prices[rateKey];
  return (usage.input_tokens * input + usage.output_tokens * output) / 1_000_000;
}

function estimatedPromptTokens(body: Record<string, unknown>): number {
  return Math.ceil(JSON.stringify(body).length / 4);
}

async function readGatewayBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 10 * 1024 * 1024) throw new HttpError(413, "Request body exceeds the 10 MB limit", "invalid_request_error");
  try { return await request.json(); }
  catch { throw new HttpError(400, "Request body must be valid JSON", "invalid_request_error"); }
}

function getApiKey(request: Request): string {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const key = request.headers.get("x-api-key") || bearer;
  if (!key || !key.startsWith("ishtik_live_")) throw new HttpError(401, "A valid Ishtik API key is required", "authentication_error");
  return key;
}

async function reserveRateLimit(key: ApiKeyRow): Promise<void> {
  const window = `${new Date().toISOString().slice(0, 16)}:00Z`;
  const row = await dbGet<{ request_count: number }>(
    `INSERT INTO rate_windows(api_key_id,window_start,request_count) VALUES(?,?,1)
     ON CONFLICT(api_key_id,window_start) DO UPDATE SET request_count=request_count+1
     WHERE request_count < ?
     RETURNING request_count`,
    key.id,
    window,
    key.rate_limit!,
  );
  if (!row) {
    throw new HttpError(429, "API key rate limit exceeded", "rate_limit_error");
  }
  scheduleBackground(dbRun("DELETE FROM rate_windows WHERE window_start < datetime('now','-2 days')"));
}

async function authenticate(request: Request): Promise<ApiKeyRow> {
  const key = getApiKey(request);
  const found = await dbGet<ApiKeyRow>(
    "SELECT id,user_id,status,rate_limit,spend_limit FROM api_keys WHERE key_hash=?",
    await hashToken(key),
  );
  if (!found || found.status !== "active") throw new HttpError(401, "Invalid or revoked Ishtik API key", "authentication_error");
  if (found.rate_limit) await reserveRateLimit(found);
  scheduleBackground(dbRun("UPDATE api_keys SET last_used_at=CURRENT_TIMESTAMP WHERE id=?", found.id));
  return found;
}

async function getRoute(key: ApiKeyRow, requestedModel: string): Promise<RouteRow> {
  const mappedRoute = await dbGet<RouteRow>(
    `SELECT a.id,? AS alias,a.target_model,a.fallback_model,a.provider_id,a.fallback_provider_id
     FROM key_model_aliases km JOIN aliases a ON a.id=km.alias_id
     WHERE km.api_key_id=? AND km.model_name=? AND a.user_id=? AND a.enabled=1`,
    requestedModel, key.id, requestedModel, key.user_id,
  );
  const route = mappedRoute ?? await dbGet<RouteRow>(
    `SELECT a.id,a.name AS alias,a.target_model,a.fallback_model,a.provider_id,a.fallback_provider_id
     FROM aliases a WHERE a.user_id=? AND a.name=? AND a.enabled=1`,
    key.user_id, requestedModel,
  );
  if (!route) throw new HttpError(404, `No enabled model alias found for "${requestedModel}"`, "model_not_found");
  return route;
}

async function getEnabledProvider(userId: string, id: string | null): Promise<ProviderRow | null> {
  if (!id) return null;
  return dbGet<ProviderRow>(
    "SELECT id,name,kind,base_url,encrypted_key,enabled FROM providers WHERE id=? AND user_id=? AND enabled=1",
    id, userId,
  );
}

async function getCandidates(userId: string, route: RouteRow): Promise<{ provider: ProviderRow; model: string }[]> {
  const [primary, fallback] = await Promise.all([
    getEnabledProvider(userId, route.provider_id),
    getEnabledProvider(userId, route.fallback_provider_id),
  ]);
  if (!primary && !fallback) throw new HttpError(503, "No enabled provider is available for this alias");
  const candidates: { provider: ProviderRow; model: string }[] = [];
  if (primary) candidates.push({ provider: primary, model: route.target_model });
  if (fallback && (fallback.id !== primary?.id || !primary)) {
    candidates.push({ provider: fallback, model: route.fallback_model || route.target_model });
  }
  return candidates;
}

async function createUsageLog(key: ApiKeyRow, alias: string, target: string, provider: string, projectedCost: number): Promise<string> {
  const id = crypto.randomUUID();
  if (key.spend_limit !== null) {
    await dbRun(
      "UPDATE usage_logs SET status=504,estimated_cost=0 WHERE api_key_id=? AND status=102 AND created_at<datetime('now','-1 hour')",
      key.id,
    );
    const result = await dbRun(
      `INSERT INTO usage_logs(id,user_id,api_key_id,alias,target_model,provider,status,input_tokens,output_tokens,estimated_cost,latency_ms)
       SELECT ?,?,?,?,?,?,102,0,0,?,0
       WHERE (SELECT COALESCE(SUM(estimated_cost),0) FROM usage_logs WHERE api_key_id=?) + ? <= ?`,
      id, key.user_id, key.id, alias, target, provider, projectedCost, key.id, projectedCost, key.spend_limit,
    );
    if (!result.meta?.changes) {
      throw new HttpError(429, "Request would exceed the API key spending cap", "rate_limit_error");
    }
    return id;
  }
  await dbRun(
    `INSERT INTO usage_logs(id,user_id,api_key_id,alias,target_model,provider,status,input_tokens,output_tokens,estimated_cost,latency_ms)
     VALUES(?,?,?,?,?,?,102,0,0,?,0)`,
    id, key.user_id, key.id, alias, target, provider, projectedCost,
  );
  return id;
}

function logUsage(id: string, target: string, provider: string, status: number, usage: Usage, latency: number): Promise<unknown> {
  return dbRun(
    `UPDATE usage_logs SET target_model=?,provider=?,status=?,input_tokens=?,output_tokens=?,estimated_cost=?,latency_ms=? WHERE id=?`,
    target, provider, status, usage.input_tokens, usage.output_tokens, costFor(target, usage), latency, id,
  );
}

function requestCostEstimate(key: ApiKeyRow, route: RouteRow, body: Record<string, unknown>, protocol: "anthropic" | "openai"): number {
  if (key.spend_limit === null) return 0;
  const inputTokens = estimatedPromptTokens(body);
  const outputTokens = typeof body.max_tokens === "number" ? body.max_tokens
    : typeof body.max_completion_tokens === "number" ? body.max_completion_tokens : 4096;
  const models = [route.target_model, ...(route.fallback_provider_id ? [route.fallback_model || route.target_model] : [])];
  const estimates = models.map((model) => {
    const match = Object.keys(prices).sort((a, b) => b.length - a.length).find((price) => model.toLowerCase().includes(price));
    if (!match) throw new HttpError(422, `Spending caps require a model with a configured price estimate (${protocol}); no request was sent`, "invalid_request_error");
    const [input, output] = prices[match];
    return (inputTokens * input + outputTokens * output) / 1_000_000;
  });
  return Math.max(...estimates);
}

async function providerRequest(provider: ProviderRow, target: string, body: Record<string, unknown>, protocol: "anthropic" | "openai"): Promise<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> {
  const base = providerBaseUrl(provider.kind, provider.base_url);
  const secret = await decrypt(provider.encrypted_key);
  if (provider.kind === "anthropic") {
    const upstreamBody = protocol === "anthropic" ? { ...body, model: target } : openAIToAnthropic(body, target);
    return { url: `${base}/messages`, headers: { "x-api-key": secret, "anthropic-version": "2023-06-01" }, body: upstreamBody };
  }
  if (provider.kind === "gemini") {
    const upstreamBody = protocol === "anthropic" ? anthropicToGemini(body, target) : openAIToGemini(body, target);
    const action = body.stream === true ? "streamGenerateContent?alt=sse" : "generateContent";
    return {
      url: `${base}/models/${encodeURIComponent(target)}:${action}${body.stream === true ? "&" : "?"}key=${encodeURIComponent(secret)}`,
      headers: {},
      body: upstreamBody,
    };
  }
  const appUrl = provider.kind === "openrouter" ? await getAppUrl() : "";
  const upstreamBody = protocol === "anthropic" ? anthropicToOpenAI(body, target) : { ...body, model: target, ...(body.stream === true ? { stream_options: { include_usage: true } } : {}) };
  return {
    url: `${base}/chat/completions`,
    headers: { Authorization: `Bearer ${secret}`, ...(provider.kind === "openrouter" ? { "HTTP-Referer": appUrl, "X-Title": "Ishtik API" } : {}) },
    body: upstreamBody,
  };
}

function openAIToGemini(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const messages = Array.isArray(body.messages) ? body.messages as { role: string; content?: unknown; tool_calls?: { id?: string; function: { name: string; arguments: string } }[]; tool_call_id?: string; name?: string }[] : [];
  const systemParts: { text: string }[] = [];
  const contents: Record<string, unknown>[] = [];
  const toolNames = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "system" || message.role === "developer") {
      systemParts.push({ text: String(message.content ?? "") });
      continue;
    }
    if (message.role === "tool" || message.role === "function") {
      const callId = message.tool_call_id ?? "";
      contents.push({ role: "user", parts: [{ functionResponse: { name: toolNames.get(callId) ?? message.name ?? callId, response: { result: message.content } } }] });
      continue;
    }
    const role = message.role === "assistant" ? "model" : "user";
    const parts: Record<string, unknown>[] = [];
    if (typeof message.content === "string" && message.content) parts.push({ text: message.content });
    if (Array.isArray(message.content)) {
      for (const rawPart of message.content) {
        const part = rawPart as Record<string, unknown>;
        if (part.type === "text") parts.push({ text: part.text ?? "" });
        if (part.type === "image_url") {
          const image = part.image_url as { url?: string } | undefined;
          const match = image?.url?.match(/^data:([^;]+);base64,(.+)$/);
          if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
          else if (image?.url) parts.push({ fileData: { mimeType: "image/*", fileUri: image.url } });
        }
      }
    }
    for (const call of message.tool_calls ?? []) {
      let args: unknown = {};
      try { args = JSON.parse(call.function.arguments); } catch { args = {}; }
      if (call.id) toolNames.set(call.id, call.function.name);
      parts.push({ functionCall: { name: call.function.name, args } });
    }
    contents.push({ role, parts });
  }
  const tools = Array.isArray(body.tools) ? [{ functionDeclarations: body.tools.map((entry) => {
    const t = entry as { function?: { name?: string; description?: string; parameters?: unknown } };
    return { name: t.function?.name, description: t.function?.description, parameters: t.function?.parameters };
  }) }] : undefined;
  const rawChoice = body.tool_choice as string | { function?: { name?: string } } | undefined;
  const mode = rawChoice === "none" ? "NONE" : rawChoice === "required" ? "ANY" : "AUTO";
  const toolConfig = rawChoice ? { functionCallingConfig: { mode, ...(typeof rawChoice === "object" && rawChoice.function?.name ? { allowedFunctionNames: [rawChoice.function.name] } : {}) } } : undefined;
  return {
    model, contents, systemInstruction: systemParts.length ? { parts: systemParts } : undefined, tools, toolConfig,
    generationConfig: { maxOutputTokens: body.max_tokens ?? body.max_completion_tokens, temperature: body.temperature, topP: body.top_p },
  };
}

function upstreamError(status: number): HttpError {
  return new HttpError(status === 429 ? 429 : status >= 500 ? 502 : 400,
    status === 429 ? "The upstream provider rate limit was reached" : `The upstream provider returned HTTP ${status}`,
    status === 429 ? "rate_limit_error" : "upstream_error");
}

function canFallback(error: unknown): boolean {
  return !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
}

function observeStream(body: ReadableStream<Uint8Array>, protocol: "anthropic" | "openai", model: string, complete: (usage: Usage, status: number) => void): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let input = 0;
  let output = 0;
  const transformLine = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return line;
    try {
      const value = JSON.parse(data) as Record<string, unknown>;
      const usage = value.usage as Record<string, number> | undefined;
      if (usage) {
        input = protocol === "anthropic" ? usage.input_tokens ?? input : usage.prompt_tokens ?? input;
        output = protocol === "anthropic" ? usage.output_tokens ?? output : usage.completion_tokens ?? output;
      }
      if (value.type === "message_start") {
        const message = value.message as { usage?: { input_tokens?: number }; model?: string };
        input = message?.usage?.input_tokens ?? input;
        if (message) message.model = model;
      }
      if (value.type === "message_delta") output = ((value.usage as { output_tokens?: number })?.output_tokens) ?? output;
      if (protocol === "openai") value.model = model;
      return `data: ${JSON.stringify(value)}`;
    } catch { return line; }
  };
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      controller.enqueue(encoder.encode(lines.map(transformLine).join("\n") + "\n"));
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) controller.enqueue(encoder.encode(transformLine(buffer)));
      complete({ input_tokens: input, output_tokens: output }, 200);
    },
  }));
}

async function attempt(provider: ProviderRow, target: string, body: Record<string, unknown>, protocol: "anthropic" | "openai", signal: AbortSignal): Promise<Response> {
  const outgoing = await providerRequest(provider, target, body, protocol);
  if (provider.kind === "custom") await assertSafeProviderDestination(outgoing.url);
  const headers: Record<string, string> = { "Content-Type": "application/json", ...outgoing.headers };
  const response = await fetch(outgoing.url, {
    method: "POST", headers, body: JSON.stringify(outgoing.body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw upstreamError(response.status);
  }
  return response;
}

function readUsage(protocol: "anthropic" | "openai", kind: string, result: Record<string, unknown>): Usage {
  if (protocol === "anthropic") {
    if (kind === "gemini") {
      const usage = result.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
      return { input_tokens: usage?.promptTokenCount ?? 0, output_tokens: usage?.candidatesTokenCount ?? 0 };
    }
    if (kind === "anthropic") {
      const usage = result.usage as { input_tokens?: number; output_tokens?: number } | undefined;
      return { input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0 };
    }
    const usage = result.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
    return { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 };
  }
  if (kind === "anthropic") {
    const usage = result.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    return { input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0 };
  }
  const usage = result.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
  return { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 };
}

export async function handleMessages(request: Request): Promise<Response> {
  const started = Date.now();
  const apiKey = await authenticate(request);
  const parsed = anthropicRequestSchema.parse(await readGatewayBody(request));
  const body = parsed as Record<string, unknown>;
  const requestedModel = parsed.model;
  const route = await getRoute(apiKey, requestedModel);
  const streaming = body.stream === true;
  const candidates = await getCandidates(apiKey.user_id, route);
  const logId = await createUsageLog(apiKey, requestedModel, candidates[0].model, candidates[0].provider.name, requestCostEstimate(apiKey, route, body, "anthropic"));
  let response: Response | null = null;
  let selected = candidates[0];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      response = await attempt(candidate.provider, candidate.model, body, "anthropic", request.signal);
      selected = candidate;
      break;
    } catch (error) {
      lastError = error;
      if (request.signal.aborted) {
        await logUsage(logId, candidate.model, candidate.provider.name, 499, { input_tokens: 0, output_tokens: 0 }, Date.now() - started);
        throw error;
      }
      if (!canFallback(error) || candidate === candidates[candidates.length - 1]) {
        const status = error instanceof HttpError ? error.status : 502;
        await logUsage(logId, candidate.model, candidate.provider.name, status, { input_tokens: 0, output_tokens: 0 }, Date.now() - started);
        throw error;
      }
    }
  }
  if (!response) throw lastError ?? new HttpError(502, "No upstream provider could serve this request");
  const finish = (usage: Usage, status: number) => scheduleBackground(logUsage(logId, selected.model, selected.provider.name, status, usage, Date.now() - started));
  if (streaming) {
    if (selected.provider.kind === "anthropic") {
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      headers.delete("Content-Encoding");
      headers.set("Cache-Control", "no-cache, no-transform");
      headers.set("Content-Type", "text/event-stream; charset=utf-8");
      return new Response(observeStream(response.body!, "anthropic", requestedModel, finish), { status: response.status, headers });
    }
    if (selected.provider.kind === "gemini") return geminiStreamToAnthropic(response.body!, requestedModel, finish);
    return openAIStreamToAnthropic(response.body!, requestedModel, finish);
  }
  let data: Record<string, unknown>;
  try { data = await response.json() as Record<string, unknown>; }
  catch { await logUsage(logId, selected.model, selected.provider.name, 502, { input_tokens: 0, output_tokens: 0 }, Date.now() - started); throw new HttpError(502, "The upstream provider returned invalid JSON", "upstream_error"); }
  let result: Record<string, unknown>;
  if (selected.provider.kind === "gemini") result = geminiToAnthropicResponse(data, requestedModel);
  else if (selected.provider.kind === "anthropic") result = { ...data, model: requestedModel };
  else result = openAIToAnthropicResponse(data, requestedModel);
  const usage = readUsage("anthropic", selected.provider.kind, data);
  await logUsage(logId, selected.model, selected.provider.name, 200, usage, Date.now() - started);
  return Response.json(result);
}

export async function handleModels(request: Request): Promise<Response> {
  const key = await authenticate(request);
  const aliases = await dbAll<{ id: string; display_name: string }>(
    `SELECT name AS id,name AS display_name FROM aliases WHERE user_id=? AND enabled=1
     UNION ALL
     SELECT km.model_name AS id,km.model_name AS display_name
     FROM key_model_aliases km
     JOIN aliases a ON a.id=km.alias_id AND a.enabled=1
     WHERE km.api_key_id=? AND km.model_name<>a.name
       AND NOT EXISTS (SELECT 1 FROM aliases g WHERE g.user_id=? AND g.name=km.model_name AND g.enabled=1)
     ORDER BY id`,
    key.user_id, key.id, key.user_id,
  );
  return Response.json({ object: "list", data: aliases.map((alias) => ({ ...alias, object: "model", created: 0, owned_by: "ishtik" })) });
}

export async function handleChatCompletions(request: Request): Promise<Response> {
  const started = Date.now();
  const apiKey = await authenticate(request);
  const parsed = openAIRequestSchema.parse(await readGatewayBody(request));
  const body = parsed as Record<string, unknown>;
  const requested = parsed.model;
  const route = await getRoute(apiKey, requested);
  const candidates = await getCandidates(apiKey.user_id, route);
  const logId = await createUsageLog(apiKey, requested, candidates[0].model, candidates[0].provider.name, requestCostEstimate(apiKey, route, body, "openai"));
  let response: Response | null = null;
  let selected = candidates[0];
  for (const candidate of candidates) {
    try { response = await attempt(candidate.provider, candidate.model, body, "openai", request.signal); selected = candidate; break; }
    catch (error) {
      if (request.signal.aborted) {
        await logUsage(logId, candidate.model, candidate.provider.name, 499, { input_tokens: 0, output_tokens: 0 }, Date.now() - started);
        throw error;
      }
      if (!canFallback(error) || candidate === candidates[candidates.length - 1]) {
        const status = error instanceof HttpError ? error.status : 502;
        await logUsage(logId, candidate.model, candidate.provider.name, status, { input_tokens: 0, output_tokens: 0 }, Date.now() - started);
        throw error;
      }
    }
  }
  if (!response) throw new HttpError(502, "No upstream provider could serve this request");
  const finish = (usage: Usage, status: number) => scheduleBackground(logUsage(logId, selected.model, selected.provider.name, status, usage, Date.now() - started));
  if (body.stream === true) {
    if (selected.provider.kind !== "anthropic" && selected.provider.kind !== "gemini") {
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      headers.delete("Content-Encoding");
      headers.set("Cache-Control", "no-cache, no-transform");
      headers.set("Content-Type", "text/event-stream; charset=utf-8");
      return new Response(observeStream(response.body!, "openai", requested, finish), { status: response.status, headers });
    }
    if (selected.provider.kind === "gemini") {
      return geminiOpenAIStream(response.body!, requested, finish);
    }
    return anthropicOpenAIStream(response.body!, requested, finish);
  }
  let data: Record<string, unknown>;
  try { data = await response.json() as Record<string, unknown>; }
  catch { await logUsage(logId, selected.model, selected.provider.name, 502, { input_tokens: 0, output_tokens: 0 }, Date.now() - started); throw new HttpError(502, "The upstream provider returned invalid JSON", "upstream_error"); }
  const result = selected.provider.kind === "anthropic"
    ? anthropicToOpenAIResponse(data, requested)
    : selected.provider.kind === "gemini"
      ? (() => {
          const a = geminiToAnthropicResponse(data, requested);
          const c = a.content as Record<string, unknown>[];
          return {
            id: a.id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: requested,
            choices: [{
              index: 0,
              message: {
                role: "assistant",
                content: c.filter((x) => x.type === "text").map((x) => x.text).join("") || null,
                ...(c.some((x) => x.type === "tool_use") ? { tool_calls: c.filter((x) => x.type === "tool_use").map((x) => ({ id: x.id, type: "function", function: { name: x.name, arguments: JSON.stringify(x.input) } })) } : {}),
              },
              finish_reason: a.stop_reason === "tool_use" ? "tool_calls" : a.stop_reason === "max_tokens" ? "length" : "stop",
            }],
            usage: { prompt_tokens: (a.usage as { input_tokens: number }).input_tokens, completion_tokens: (a.usage as { output_tokens: number }).output_tokens },
          };
        })()
      : { ...data, model: requested };
  await logUsage(logId, selected.model, selected.provider.name, 200, readUsage("openai", selected.provider.kind, data), Date.now() - started);
  return Response.json(result);
}

function geminiOpenAIStream(body: ReadableStream<Uint8Array>, model: string, done: (usage: Usage, status: number) => void): Response {
  const intermediate = geminiStreamToAnthropic(body, model, () => undefined);
  return anthropicOpenAIStream(intermediate.body!, model, done);
}

function anthropicOpenAIStream(body: ReadableStream<Uint8Array>, model: string, done: (usage: Usage, status: number) => void): Response {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      const id = `chatcmpl-${crypto.randomUUID()}`;
      let buffer = "";
      let input = 0;
      let output = 0;
      let created = false;
      const write = (value: Record<string, unknown>) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
      const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) => ({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason }] });
      const parse = (line: string) => {
        if (!line.startsWith("data:")) return;
        let event: Record<string, unknown>;
        try { event = JSON.parse(line.slice(5).trim()); } catch { return; }
        if (!created) { write(chunk({ role: "assistant" })); created = true; }
        if (event.type === "content_block_delta") {
          const delta = event.delta as Record<string, unknown>;
          if (delta.type === "text_delta") write(chunk({ content: delta.text }));
          if (delta.type === "input_json_delta") write(chunk({ tool_calls: [{ index: event.index, function: { arguments: delta.partial_json } }] }));
        } else if (event.type === "content_block_start") {
          const block = event.content_block as Record<string, unknown>;
          if (block?.type === "tool_use") write(chunk({ tool_calls: [{ index: event.index, id: block.id, type: "function", function: { name: block.name, arguments: "" } }] }));
        } else if (event.type === "message_start") {
          const message = event.message as { usage?: { input_tokens?: number } };
          input = message?.usage?.input_tokens ?? input;
        } else if (event.type === "message_delta") {
          const delta = event.delta as { stop_reason?: string };
          const usage = event.usage as { output_tokens?: number };
          output = usage?.output_tokens ?? output;
          write(chunk({}, delta?.stop_reason === "tool_use" ? "tool_calls" : delta?.stop_reason === "max_tokens" ? "length" : "stop"));
        } else if (event.type === "message_stop") {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        }
      };
      try {
        while (true) {
          const { value, done: ended } = await reader.read();
          if (ended) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) parse(line);
        }
        buffer += decoder.decode();
        if (buffer.trim()) parse(buffer);
        done({ input_tokens: input, output_tokens: output }, 200);
      } catch {
        write({ error: { message: "The upstream stream ended unexpectedly", type: "api_error" } });
        done({ input_tokens: input, output_tokens: output }, 502);
      } finally { controller.close(); reader.releaseLock(); }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
}
