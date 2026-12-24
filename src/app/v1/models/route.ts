import { handleModels } from "@/lib/gateway";
import { jsonError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try { return await handleModels(request); }
  catch (error) { return jsonError(error); }
}
