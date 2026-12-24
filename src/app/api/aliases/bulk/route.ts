import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { uniqueModelAlias } from "@/lib/model-alias";
import { z } from "zod";

const bulkCreateSchema = z.object({
  providerId: z.string().uuid(),
  modelIds: z.array(z.string().trim().min(1).max(256)).min(1).max(20000),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const input = bulkCreateSchema.parse(await readJson(request));
    const provider = db.prepare("SELECT id FROM providers WHERE id=? AND user_id=?").get(input.providerId, user.id);
    if (!provider) throw new HttpError(404, "Provider not found");

    const uniqueModels = [...new Set(input.modelIds)];
    let created = 0;
    let skipped = 0;

    db.exec("BEGIN IMMEDIATE");
    try {
      const currentAliases = db.prepare("SELECT name,provider_id,target_model FROM aliases WHERE user_id=?").all(user.id) as
        { name: string; provider_id: string; target_model: string }[];
      const names = new Set(currentAliases.map((alias) => alias.name));
      const reservedNames = db.prepare(`SELECT km.model_name AS name FROM key_model_aliases km
        JOIN api_keys k ON k.id=km.api_key_id WHERE k.user_id=?`).all(user.id) as { name: string }[];
      for (const { name } of reservedNames) names.add(name);
      const routes = new Set(currentAliases.map((alias) => `${alias.provider_id}\u0000${alias.target_model}`));
      const insert = db.prepare(`INSERT INTO aliases(id,user_id,name,provider_id,target_model,enabled)
        VALUES(?,?,?,?,?,1)`);

      for (const model of uniqueModels) {
        const route = `${input.providerId}\u0000${model}`;
        if (routes.has(route)) {
          skipped += 1;
          continue;
        }
        const name = uniqueModelAlias(model, names);
        insert.run(randomUUID(), user.id, name, input.providerId, model);
        names.add(name);
        routes.add(route);
        created += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return Response.json({ created, skipped }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
