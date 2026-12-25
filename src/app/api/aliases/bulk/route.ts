import { assertSameOrigin, requireUser } from "@/lib/auth";
import { dbAll, dbBatch, dbGet, type SqlStatement } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { uniqueModelAlias } from "@/lib/model-alias";
import { z } from "zod";

const bulkCreateSchema = z.object({
  providerId: z.string().uuid(),
  modelIds: z.array(z.string().trim().min(1).max(256)).min(1).max(20000),
});

const BATCH_SIZE = 100;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const input = bulkCreateSchema.parse(await readJson(request));
    const provider = await dbGet("SELECT id FROM providers WHERE id=? AND user_id=?", input.providerId, user.id);
    if (!provider) throw new HttpError(404, "Provider not found");

    const uniqueModels = [...new Set(input.modelIds)];
    const [currentAliases, reservedNames] = await Promise.all([
      dbAll<{ name: string; provider_id: string; target_model: string }>(
        "SELECT name,provider_id,target_model FROM aliases WHERE user_id=?",
        user.id,
      ),
      dbAll<{ name: string }>(
        `SELECT km.model_name AS name FROM key_model_aliases km
         JOIN api_keys k ON k.id=km.api_key_id WHERE k.user_id=?`,
        user.id,
      ),
    ]);

    const names = new Set(currentAliases.map((alias) => alias.name));
    for (const { name } of reservedNames) names.add(name);
    const routes = new Set(currentAliases.map((alias) => `${alias.provider_id}\u0000${alias.target_model}`));

    const statements: SqlStatement[] = [];
    let skipped = 0;

    for (const model of uniqueModels) {
      const route = `${input.providerId}\u0000${model}`;
      if (routes.has(route)) {
        skipped += 1;
        continue;
      }
      const name = uniqueModelAlias(model, names);
      statements.push({
        sql: `INSERT OR IGNORE INTO aliases(id,user_id,name,provider_id,target_model,enabled)
              VALUES(?,?,?,?,?,1)`,
        params: [crypto.randomUUID(), user.id, name, input.providerId, model],
      });
      names.add(name);
      routes.add(route);
    }

    let created = 0;
    for (let i = 0; i < statements.length; i += BATCH_SIZE) {
      const results = await dbBatch(statements.slice(i, i + BATCH_SIZE));
      for (const result of results) {
        if (result.meta?.changes) created += 1;
        else skipped += 1;
      }
    }

    return Response.json({ created, skipped }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
