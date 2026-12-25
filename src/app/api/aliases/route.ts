import { assertSameOrigin, requireUser } from "@/lib/auth";
import { dbAll, dbGet, dbRun } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { aliasSchema } from "@/lib/schemas";

export async function GET() {
  try {
    const user = await requireUser();
    const aliases = await dbAll(
      `SELECT a.id,a.name,a.provider_id,a.target_model,a.fallback_provider_id,a.fallback_model,a.enabled,
         p.name AS provider_name,p.kind AS provider_kind,fp.name AS fallback_provider_name
       FROM aliases a JOIN providers p ON p.id=a.provider_id
       LEFT JOIN providers fp ON fp.id=a.fallback_provider_id WHERE a.user_id=? ORDER BY a.created_at DESC`,
      user.id,
    );
    return Response.json({ aliases });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const input = aliasSchema.parse(await readJson(request));
    const provider = await dbGet("SELECT id FROM providers WHERE id=? AND user_id=?", input.providerId, user.id);
    if (!provider) throw new HttpError(400, "Selected provider does not exist");
    if (await dbGet(
      `SELECT 1 AS found FROM key_model_aliases km JOIN api_keys k ON k.id=km.api_key_id
       WHERE k.user_id=? AND km.model_name=? LIMIT 1`,
      user.id, input.name,
    )) {
      throw new HttpError(409, "That alias name is already reserved for an API key");
    }
    if (input.fallbackProviderId && !await dbGet("SELECT id FROM providers WHERE id=? AND user_id=?", input.fallbackProviderId, user.id)) {
      throw new HttpError(400, "Fallback provider does not exist");
    }
    const id = crypto.randomUUID();
    try {
      await dbRun(
        `INSERT INTO aliases(id,user_id,name,provider_id,target_model,fallback_provider_id,fallback_model,enabled)
         VALUES(?,?,?,?,?,?,?,?)`,
        id, user.id, input.name, input.providerId, input.targetModel,
        input.fallbackProviderId || null, input.fallbackModel || null, input.enabled ? 1 : 0,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) throw new HttpError(409, "An alias with this name already exists");
      throw error;
    }
    return Response.json({ alias: { id, ...input } }, { status: 201 });
  } catch (error) { return jsonError(error); }
}
