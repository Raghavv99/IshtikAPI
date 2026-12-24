import { handleChatCompletions } from "@/lib/gateway";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try { return await handleChatCompletions(request); }
  catch (error) { return jsonError(error); }
}
