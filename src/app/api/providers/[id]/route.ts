import { requireUser } from "@/lib/auth";
import { encrypt } from "@/lib/crypto";
import { db } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { providerKind } from "@/lib/schemas";
import { providerBaseUrl } from "@/lib/router";
import { z } from "zod";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  apiKey: z.string().trim().min(1).max(4096).optional(),
  baseUrl: z.string().trim().url().optional().or(z.literal("")),
  enabled: z.boolean().optional(),
  kind: providerKind.optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await context.params;
    const input = patchSchema.parse(await readJson(request));
    const existing = db.prepare("SELECT id FROM providers WHERE id=? AND user_id=?").get(id, user.id);
    if (!existing) throw new HttpError(404, "Provider not found");
    if (input.kind || input.baseUrl !== undefined) {
      const current = db.prepare("SELECT kind,base_url FROM providers WHERE id=? AND user_id=?").get(id, user.id) as { kind: string; base_url: string | null };
      try { providerBaseUrl(input.kind ?? current.kind, input.baseUrl === undefined ? current.base_url : input.baseUrl || null); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid provider base URL", "invalid_request_error"); }
    }
    const fields: string[] = [];
    const values: (string | number | null)[] = [];
    if (input.name !== undefined) { fields.push("name=?"); values.push(input.name); }
    if (input.kind !== undefined) { fields.push("kind=?"); values.push(input.kind); }
    if (input.baseUrl !== undefined) { fields.push("base_url=?"); values.push(input.baseUrl || null); }
    if (input.apiKey !== undefined) { fields.push("encrypted_key=?"); values.push(encrypt(input.apiKey)); }
    if (input.enabled !== undefined) { fields.push("enabled=?"); values.push(input.enabled ? 1 : 0); }
    if (fields.length) db.prepare(`UPDATE providers SET ${fields.join(",")} WHERE id=? AND user_id=?`).run(...values, id, user.id);
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await context.params;
    const result = db.prepare("DELETE FROM providers WHERE id=? AND user_id=?").run(id, user.id);
    if (!result.changes) throw new HttpError(404, "Provider not found");
    return Response.json({ ok: true });
  } catch (error) { return jsonError(error); }
}
