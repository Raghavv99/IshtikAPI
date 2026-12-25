import { assertSameOrigin, requireUser } from "@/lib/auth";
import { dbGet, dbRun } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { aliasSchema } from "@/lib/schemas";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await context.params;
    const input = aliasSchema.partial().parse(await readJson(request));
    const existing = await dbGet("SELECT id FROM aliases WHERE id=? AND user_id=?", id, user.id);
    if (!existing) throw new HttpError(404, "Alias not found");
    if (input.name && await dbGet(
      `SELECT 1 AS found FROM key_model_aliases km JOIN api_keys k ON k.id=km.api_key_id
       WHERE k.user_id=? AND km.model_name=? AND km.alias_id<>? LIMIT 1`,
      user.id, input.name, id,
    )) {
      throw new HttpError(409, "That alias name is already reserved for another API key route");
    }
    if (input.providerId && !await dbGet("SELECT id FROM providers WHERE id=? AND user_id=?", input.providerId, user.id)) {
      throw new HttpError(400, "Provider not found");
    }
    if (input.fallbackProviderId && !await dbGet("SELECT id FROM providers WHERE id=? AND user_id=?", input.fallbackProviderId, user.id)) {
      throw new HttpError(400, "Fallback provider not found");
    }
    const columns: Record<string, string> = {
      name: "name",
      providerId: "provider_id",
      targetModel: "target_model",
      fallbackProviderId: "fallback_provider_id",
      fallbackModel: "fallback_model",
      enabled: "enabled",
    };
    const entries = Object.entries(input).filter(([key]) => key in columns);
    if (entries.length) {
      const updates = entries.map(([key]) => `${columns[key]}=?`).join(",");
      const values = entries.map(([, value]) => typeof value === "boolean" ? (value ? 1 : 0) : (value || null));
      try {
        await dbRun(`UPDATE aliases SET ${updates} WHERE id=? AND user_id=?`, ...values, id, user.id);
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) throw new HttpError(409, "An alias with this name already exists");
        throw error;
      }
    }
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await context.params;
    const result = await dbRun("DELETE FROM aliases WHERE id=? AND user_id=?", id, user.id);
    if (!result.meta?.changes) throw new HttpError(404, "Alias not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}
