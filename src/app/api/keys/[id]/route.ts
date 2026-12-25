import { assertSameOrigin, requireUser } from "@/lib/auth";
import { dbRun } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await context.params;
    const body = await readJson(request) as { status?: unknown };
    if (body.status !== "active" && body.status !== "revoked") throw new HttpError(400, "Status must be active or revoked");
    const result = await dbRun("UPDATE api_keys SET status=? WHERE id=? AND user_id=?", body.status, id, user.id);
    if (!result.meta?.changes) throw new HttpError(404, "API key not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await context.params;
    const result = await dbRun("DELETE FROM api_keys WHERE id=? AND user_id=?", id, user.id);
    if (!result.meta?.changes) throw new HttpError(404, "API key not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}
