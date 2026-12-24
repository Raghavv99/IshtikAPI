import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await context.params;
    const body = await readJson(request) as { status?: unknown };
    if (body.status !== "active" && body.status !== "revoked") throw new HttpError(400, "Status must be active or revoked");
    const result = db.prepare("UPDATE api_keys SET status=? WHERE id=? AND user_id=?").run(body.status, id, user.id);
    if (!result.changes) throw new HttpError(404, "API key not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await context.params;
    const result = db.prepare("DELETE FROM api_keys WHERE id=? AND user_id=?").run(id, user.id);
    if (!result.changes) throw new HttpError(404, "API key not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}
