const randomUUID = () => crypto.randomUUID();

type Usage = { input_tokens: number; output_tokens: number };

export function anthropicEvent(type: string, value: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
}

export function openAIStreamToAnthropic(
  body: ReadableStream<Uint8Array>,
  model: string,
  onComplete: (usage: Usage, status: number) => void,
): Response {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const messageId = `msg_${randomUUID()}`;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      let buffer = "";
      let started = false;
      let textStarted = false;
      let inputTokens = 0;
      let outputTokens = 0;
      let stopReason = "end_turn";
      let nextBlock = 0;
      let textBlock: number | null = null;
      const toolBlocks = new Map<number, { block: number; started: boolean; id: string; name: string; pendingArguments: string }>();
      const send = (type: string, value: Record<string, unknown>) => controller.enqueue(encoder.encode(anthropicEvent(type, value)));
      const startMessage = () => {
        if (started) return;
        started = true;
        send("message_start", { type: "message_start", message: { id: messageId, type: "message", role: "assistant", content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
      };
      const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let chunk: Record<string, unknown>;
        try { chunk = JSON.parse(data); } catch { return; }
        startMessage();
        const usage = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (usage) { inputTokens = usage.prompt_tokens ?? inputTokens; outputTokens = usage.completion_tokens ?? outputTokens; }
        const choices = chunk.choices as { delta?: Record<string, unknown>; finish_reason?: string | null }[] | undefined;
        const choice = choices?.[0];
        const delta = choice?.delta;
        const content = delta?.content;
        if (typeof content === "string" && content) {
          if (textBlock === null) {
            textStarted = true;
            textBlock = nextBlock++;
            send("content_block_start", { type: "content_block_start", index: textBlock, content_block: { type: "text", text: "" } });
          }
          send("content_block_delta", { type: "content_block_delta", index: textBlock, delta: { type: "text_delta", text: content } });
        }
        const calls = delta?.tool_calls as { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] | undefined;
        for (const call of calls ?? []) {
          const index = call.index ?? 0;
          let state = toolBlocks.get(index);
          if (!state) {
            state = { block: -1, started: false, id: "", name: "", pendingArguments: "" };
            toolBlocks.set(index, state);
          }
          if (call.id) state.id = call.id;
          if (call.function?.name) state.name += call.function.name;
          const beginToolBlock = () => {
            if (state.started) return;
            state.block = nextBlock++;
            state.started = true;
            send("content_block_start", { type: "content_block_start", index: state.block, content_block: { type: "tool_use", id: state.id || `toolu_${randomUUID()}`, name: state.name, input: {} } });
            if (state.pendingArguments) {
              send("content_block_delta", { type: "content_block_delta", index: state.block, delta: { type: "input_json_delta", partial_json: state.pendingArguments } });
              state.pendingArguments = "";
            }
          };
          if (call.function?.arguments) {
            if (!state.started && !state.name) {
              state.pendingArguments += call.function.arguments;
            } else {
              beginToolBlock();
              send("content_block_delta", { type: "content_block_delta", index: state.block, delta: { type: "input_json_delta", partial_json: call.function.arguments } });
            }
          }
          stopReason = "tool_use";
        }
        if (choice?.finish_reason === "length") stopReason = "max_tokens";
        else if (choice?.finish_reason && choice.finish_reason !== "tool_calls" && stopReason !== "tool_use") stopReason = "end_turn";
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) consume(line);
        }
        buffer += decoder.decode();
        if (buffer.trim()) consume(buffer);
        startMessage();
        if (textStarted && textBlock !== null) send("content_block_stop", { type: "content_block_stop", index: textBlock });
        for (const state of toolBlocks.values()) {
          if (!state.started) {
            state.block = nextBlock++;
            state.started = true;
            send("content_block_start", { type: "content_block_start", index: state.block, content_block: { type: "tool_use", id: state.id || `toolu_${randomUUID()}`, name: state.name, input: {} } });
            if (state.pendingArguments) send("content_block_delta", { type: "content_block_delta", index: state.block, delta: { type: "input_json_delta", partial_json: state.pendingArguments } });
          }
          send("content_block_stop", { type: "content_block_stop", index: state.block });
        }
        send("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } });
        send("message_stop", { type: "message_stop" });
        onComplete({ input_tokens: inputTokens, output_tokens: outputTokens }, 200);
      } catch {
        send("error", { type: "error", error: { type: "api_error", message: "The upstream stream ended unexpectedly" } });
        onComplete({ input_tokens: inputTokens, output_tokens: outputTokens }, 502);
      } finally {
        controller.close();
        reader.releaseLock();
      }
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}

export function geminiStreamToAnthropic(
  body: ReadableStream<Uint8Array>,
  model: string,
  onComplete: (usage: Usage, status: number) => void,
): Response {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      let buffer = "";
      let started = false;
      let textStarted = false;
      let nextBlock = 0;
      let textBlock: number | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      let stopReason = "end_turn";
      const send = (type: string, value: Record<string, unknown>) => controller.enqueue(encoder.encode(anthropicEvent(type, value)));
      const messageId = `msg_${randomUUID()}`;
      const startMessage = () => {
        if (started) return;
        started = true;
        send("message_start", { type: "message_start", message: { id: messageId, type: "message", role: "assistant", content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
      };
      const consume = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data) return;
        let chunk: Record<string, unknown>;
        try { chunk = JSON.parse(data); } catch { return; }
        startMessage();
        const usage = chunk.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
        if (usage) { inputTokens = usage.promptTokenCount ?? inputTokens; outputTokens = usage.candidatesTokenCount ?? outputTokens; }
        const candidate = (chunk.candidates as { content?: { parts?: Record<string, unknown>[] }; finishReason?: string }[] | undefined)?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          if (typeof part.text === "string" && part.text) {
            if (!textStarted) {
              textStarted = true;
              textBlock = nextBlock++;
              send("content_block_start", { type: "content_block_start", index: textBlock, content_block: { type: "text", text: "" } });
            }
            send("content_block_delta", { type: "content_block_delta", index: textBlock, delta: { type: "text_delta", text: part.text } });
          }
          if (part.functionCall && typeof part.functionCall === "object") {
            const call = part.functionCall as { name?: string; args?: unknown };
            const index = nextBlock++;
            send("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${randomUUID()}`, name: call.name ?? "", input: {} } });
            send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.args ?? {}) } });
            send("content_block_stop", { type: "content_block_stop", index });
            stopReason = "tool_use";
          }
        }
        if (candidate?.finishReason === "MAX_TOKENS") stopReason = "max_tokens";
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) consume(line);
        }
        buffer += decoder.decode();
        if (buffer.trim()) consume(buffer);
        startMessage();
        if (textStarted && textBlock !== null) send("content_block_stop", { type: "content_block_stop", index: textBlock });
        send("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } });
        send("message_stop", { type: "message_stop" });
        onComplete({ input_tokens: inputTokens, output_tokens: outputTokens }, 200);
      } catch {
        send("error", { type: "error", error: { type: "api_error", message: "The upstream stream ended unexpectedly" } });
        onComplete({ input_tokens: inputTokens, output_tokens: outputTokens }, 502);
      } finally {
        controller.close();
        reader.releaseLock();
      }
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
