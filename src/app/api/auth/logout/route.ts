import { assertSameOrigin, destroySession } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await destroySession(request);
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}
