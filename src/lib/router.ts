import "server-only";
import { lookup } from "node:dns/promises";

export type ProviderKind = "openai" | "anthropic" | "gemini" | "openrouter" | "custom";
const urls: Record<Exclude<ProviderKind, "custom">, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: "https://openrouter.ai/api/v1",
};

function isIP(address: string): 0 | 4 | 6 {
  const ipv4Parts = address.split(".");
  if (ipv4Parts.length === 4 && ipv4Parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255 && String(Number(part)) === part)) {
    return 4;
  }
  if (!address.includes(":")) return 0;
  try {
    const parsed = new URL(`http://[${address}]/`);
    return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]") ? 6 : 0;
  } catch {
    return 0;
  }
}

export function providerBaseUrl(kind: string, custom: string | null): string {
  const url = kind === "custom" ? custom : urls[kind as Exclude<ProviderKind, "custom">];
  if (!url) throw new Error("Custom provider requires a base URL");
  const parsed = new URL(url);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const localDevelopment = process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "::1"].includes(hostname);
  if (parsed.protocol !== "https:" && !localDevelopment) {
    throw new Error("Provider base URLs must use HTTPS");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash ||
    hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".localhost") ||
    !localDevelopment && (hostname === "localhost" || isIP(hostname) && !isPublicAddress(hostname))) {
    throw new Error("Provider base URL host is not allowed");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
      !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 198 && (b === 18 || b === 19));
  }
  const normalized = address.toLowerCase();
  if (normalized.startsWith("::ffff:")) return isPublicAddress(normalized.slice(7));
  return /^[23][\da-f]*:/i.test(normalized) && !normalized.startsWith("2001:db8:");
}

export async function assertSafeProviderDestination(url: string): Promise<void> {
  const hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "::1"].includes(hostname)) return;
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new Error("Provider base URL resolves to a private or reserved address");
    return;
  }
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Provider base URL resolves to a private or reserved address");
  }
}

export type ChatMessage = { role: string; content?: unknown; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]; tool_call_id?: string; name?: string };

function toOpenAIContent(content: unknown): unknown {
  if (typeof content === "string" || content == null) return content ?? "";
  if (!Array.isArray(content)) return String(content);
  const converted: unknown[] = [];
  for (const block of content) {
    const b = block as Record<string, unknown>;
    if (b.type === "text") converted.push({ type: "text", text: b.text ?? "" });
    if (b.type === "image") {
      const source = b.source as Record<string, unknown> | undefined;
      if (source?.type === "url") converted.push({ type: "image_url", image_url: { url: source.url } });
      if (source?.type === "base64") converted.push({ type: "image_url", image_url: { url: `data:${source.media_type};base64,${source.data}` } });
    }
  }
  return converted;
}

export function anthropicToOpenAI(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const messages: ChatMessage[] = [];
  const system = body.system;
  if (typeof system === "string") messages.push({ role: "system", content: system });
  else if (Array.isArray(system)) messages.push({ role: "system", content: toOpenAIContent(system) });
  for (const raw of (Array.isArray(body.messages) ? body.messages : [])) {
    const message = raw as { role: string; content: unknown };
    if (!Array.isArray(message.content)) {
      messages.push({ role: message.role, content: message.content });
      continue;
    }
    const standard: unknown[] = [];
    for (const rawBlock of message.content) {
      const block = rawBlock as Record<string, unknown>;
      if (block.type === "tool_use") {
        messages.push({ role: "assistant", content: standard.length ? standard : null, tool_calls: [{
          id: String(block.id), type: "function", function: { name: String(block.name), arguments: JSON.stringify(block.input ?? {}) },
        }] });
        standard.length = 0;
      } else if (block.type === "tool_result") {
        const result = Array.isArray(block.content) ? toOpenAIContent(block.content) : block.content;
        messages.push({ role: "tool", tool_call_id: String(block.tool_use_id), content: typeof result === "string" ? result : JSON.stringify(result) });
      } else {
        standard.push(block);
      }
    }
    if (standard.length) messages.push({ role: message.role, content: toOpenAIContent(standard) });
  }
  const tools = Array.isArray(body.tools) ? body.tools.map((tool) => {
    const t = tool as Record<string, unknown>;
    return { type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema ?? { type: "object", properties: {} } } };
  }) : undefined;
  const result: Record<string, unknown> = {
    model, messages, max_tokens: body.max_tokens,
    stream: body.stream === true,
  };
  for (const key of ["temperature", "top_p", "stop_sequences"] as const) {
    if (body[key] !== undefined) result[key === "stop_sequences" ? "stop" : key] = body[key];
  }
  if (tools?.length) result.tools = tools;
  const choice = body.tool_choice as Record<string, unknown> | string | undefined;
  if (typeof choice === "string") result.tool_choice = choice === "any" ? "required" : choice;
  else if (choice?.type === "tool" && choice.name) result.tool_choice = { type: "function", function: { name: choice.name } };
  else if (choice?.type === "none") result.tool_choice = "none";
  return result;
}

export function openAIToAnthropic(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const rawMessages = Array.isArray(body.messages) ? body.messages as ChatMessage[] : [];
  const system = rawMessages.filter((m) => m.role === "system" || m.role === "developer").map((m) => m.content).join("\n");
  const messages = rawMessages.filter((m) => m.role !== "system" && m.role !== "developer").map((m) => {
    if (m.role === "tool") return { role: "user", content: [{ type: "tool_result", tool_use_id: m.tool_call_id, content: m.content }] };
    const content = m.content;
    if (Array.isArray(content)) {
      return { role: m.role, content: content.map((item) => {
        const part = item as Record<string, unknown>;
        if (part.type === "image_url") {
          const image = part.image_url as { url?: string };
          const match = image?.url?.match(/^data:([^;]+);base64,(.+)$/);
          return match ? { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } } : { type: "image", source: { type: "url", url: image?.url } };
        }
        return { type: "text", text: part.text ?? "" };
      }) };
    }
    const mapped: Record<string, unknown>[] = [];
    if (typeof content === "string" && content) mapped.push({ type: "text", text: content });
    for (const call of m.tool_calls ?? []) {
      let input: unknown = {};
      try { input = JSON.parse(call.function.arguments); } catch { input = {}; }
      mapped.push({ type: "tool_use", id: call.id, name: call.function.name, input });
    }
    return { role: m.role, content: mapped.length ? mapped : [{ type: "text", text: "" }] };
  });
  const tools = Array.isArray(body.tools) ? body.tools.map((entry) => {
    const t = entry as { function?: { name?: string; description?: string; parameters?: unknown } };
    return { name: t.function?.name, description: t.function?.description, input_schema: t.function?.parameters ?? { type: "object", properties: {} } };
  }) : [];
  const rawChoice = body.tool_choice as string | { function?: { name?: string } } | undefined;
  const toolChoice = rawChoice === "auto" ? { type: "auto" }
    : rawChoice === "none" ? { type: "none" }
      : rawChoice === "required" ? { type: "any" }
        : typeof rawChoice === "object" && rawChoice.function?.name ? { type: "tool", name: rawChoice.function.name } : undefined;
  return {
    model, messages, system: system || undefined,
    max_tokens: body.max_tokens ?? body.max_completion_tokens ?? 1024,
    temperature: body.temperature, top_p: body.top_p, tool_choice: toolChoice,
    stream: body.stream === true, tools: tools.length ? tools : undefined,
  };
}

export function anthropicToOpenAIResponse(response: Record<string, unknown>, requestedModel: string) {
  const content = Array.isArray(response.content) ? response.content as Record<string, unknown>[] : [];
  const text = content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const toolCalls = content.filter((b) => b.type === "tool_use").map((b) => ({
    id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
  }));
  const usage = response.usage as { input_tokens?: number; output_tokens?: number } | undefined;
  return {
    id: response.id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: requestedModel,
    choices: [{ index: 0, message: { role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
      finish_reason: response.stop_reason === "tool_use" ? "tool_calls" : response.stop_reason === "max_tokens" ? "length" : "stop" }],
    usage: { prompt_tokens: usage?.input_tokens ?? 0, completion_tokens: usage?.output_tokens ?? 0, total_tokens: (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0) },
  };
}

export function openAIToAnthropicResponse(response: Record<string, unknown>, requestedModel: string) {
  const choice = (Array.isArray(response.choices) ? response.choices[0] : {}) as { message?: Record<string, unknown>; finish_reason?: string };
  const message = choice.message ?? {};
  const content: Record<string, unknown>[] = [];
  if (typeof message.content === "string" && message.content) content.push({ type: "text", text: message.content });
  for (const call of (message.tool_calls as ChatMessage["tool_calls"]) ?? []) {
    if (!call) continue;
    let input: unknown = {};
    try { input = JSON.parse(call.function.arguments); } catch { input = {}; }
    content.push({ type: "tool_use", id: call.id, name: call.function.name, input });
  }
  const usage = response.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
  return {
    id: response.id ?? `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: requestedModel, content,
    stop_reason: choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason === "length" ? "max_tokens" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0 },
  };
}

export function anthropicToGemini(body: Record<string, unknown>, model: string) {
  const contents: Record<string, unknown>[] = [];
  const toolNames = new Map<string, string>();
  const rawMessages = Array.isArray(body.messages) ? body.messages as { role: string; content: unknown }[] : [];
  for (const message of rawMessages) {
    const role = message.role === "assistant" ? "model" : "user";
    const blocks = Array.isArray(message.content) ? message.content as Record<string, unknown>[] : [{ type: "text", text: message.content }];
    const parts: Record<string, unknown>[] = [];
    for (const block of blocks) {
      if (block.type === "text") parts.push({ text: block.text ?? "" });
      else if (block.type === "image") {
        const src = block.source as Record<string, unknown> | undefined;
        if (src?.type === "base64") parts.push({ inlineData: { mimeType: src.media_type, data: src.data } });
        else if (src?.type === "url") parts.push({ fileData: { mimeType: "image/*", fileUri: src.url } });
      }       else if (block.type === "tool_use") {
        toolNames.set(String(block.id), String(block.name));
        parts.push({ functionCall: { name: block.name, args: block.input ?? {} } });
      } else if (block.type === "tool_result") {
        parts.push({ functionResponse: { name: toolNames.get(String(block.tool_use_id)) ?? block.name, response: { result: block.content } } });
      }
    }
    contents.push({ role, parts });
  }
  const system = typeof body.system === "string" ? body.system : Array.isArray(body.system)
    ? (body.system as { text?: string }[]).map((b) => b.text ?? "").join("\n") : undefined;
  const tools = Array.isArray(body.tools) ? [{ functionDeclarations: body.tools.map((t) => {
    const tool = t as Record<string, unknown>;
    return { name: tool.name, description: tool.description, parameters: tool.input_schema };
  }) }] : undefined;
  const choice = body.tool_choice as string | { type?: string; name?: string } | undefined;
  const toolMode = choice === "none" ? "NONE" : choice === "any" ? "ANY" : "AUTO";
  const toolConfig = choice ? { functionCallingConfig: { mode: toolMode, ...(typeof choice === "object" && choice.type === "tool" && choice.name ? { allowedFunctionNames: [choice.name] } : {}) } } : undefined;
  return {
    model, contents,
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    tools, toolConfig,
    generationConfig: { maxOutputTokens: body.max_tokens, temperature: body.temperature, topP: body.top_p, stopSequences: body.stop_sequences },
  };
}

export function geminiToAnthropicResponse(response: Record<string, unknown>, requestedModel: string) {
  const candidates = response.candidates as { content?: { parts?: Record<string, unknown>[] }; finishReason?: string }[] | undefined;
  const content: Record<string, unknown>[] = [];
  for (const part of candidates?.[0]?.content?.parts ?? []) {
    if (typeof part.text === "string") content.push({ type: "text", text: part.text });
    if (part.functionCall && typeof part.functionCall === "object") {
      const call = part.functionCall as { name?: string; args?: unknown };
      content.push({ type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: call.name, input: call.args ?? {} });
    }
  }
  const usage = response.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
  const reason = candidates?.[0]?.finishReason;
  return {
    id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: requestedModel, content,
    stop_reason: reason === "MAX_TOKENS" ? "max_tokens" : content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: usage?.promptTokenCount ?? 0, output_tokens: usage?.candidatesTokenCount ?? 0 },
  };
}
