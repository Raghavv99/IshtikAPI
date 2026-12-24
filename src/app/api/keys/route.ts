import { randomBytes, randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { hashToken } from "@/lib/crypto";
import { db } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { z } from "zod";

const createSchema = z.object({
  label: z.string().trim().min(1).max(64),
  rateLimit: z.number().int().min(1).max(10000).optional().nullable(),
  spendLimit: z.number().positive().max(1000000).optional().nullable(),
  aliasId: z.string().uuid().optional().or(z.literal("")),
  modelName: z.string().trim().min(1).max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/, "Use letters, numbers, dots, underscores, colons, or hyphens for model names")
    .optional().or(z.literal("")),
}).superRefine((input, context) => {
  if (Boolean(input.aliasId) !== Boolean(input.modelName)) {
    context.addIssue({ code: "custom", path: ["modelName"], message: "Choose a model route and enter its client-facing name together" });
  }
});

export async function GET() {
  try {
    const user = await requireUser();
    const keys = db.prepare(`
      SELECT k.id,k.label,k.prefix,k.status,k.rate_limit,k.spend_limit,k.created_at,k.last_used_at,
        km.model_name, a.name AS route_alias,
        COUNT(u.id) AS requests,COALESCE(SUM(u.estimated_cost),0) AS estimated_spend
      FROM api_keys k LEFT JOIN usage_logs u ON u.api_key_id=k.id
      LEFT JOIN key_model_aliases km ON km.api_key_id=k.id
      LEFT JOIN aliases a ON a.id=km.alias_id
      WHERE k.user_id=? GROUP BY k.id ORDER BY k.created_at DESC
    `).all(user.id);
    return Response.json({ keys });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const input = createSchema.parse(await readJson(request));
    let route: { id: string; name: string } | undefined;
    if (input.aliasId) {
      route = db.prepare("SELECT id,name FROM aliases WHERE id=? AND user_id=? AND enabled=1")
        .get(input.aliasId, user.id) as { id: string; name: string } | undefined;
      if (!route) throw new HttpError(400, "Selected model route does not exist or is disabled");
      if (input.modelName && input.modelName !== route.name && db.prepare("SELECT 1 FROM aliases WHERE user_id=? AND name=?").get(user.id, input.modelName)) {
        throw new HttpError(409, "That model name is already used by another workspace route");
      }
    }
    const secret = `ishtik_live_${randomBytes(32).toString("base64url")}`;
    const id = randomUUID();
    const prefix = `${secret.slice(0, 19)}...`;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO api_keys(id,user_id,label,prefix,key_hash,rate_limit,spend_limit) VALUES(?,?,?,?,?,?,?)")
        .run(id, user.id, input.label, prefix, hashToken(secret), input.rateLimit ?? null, input.spendLimit ?? null);
      if (route && input.modelName) {
        db.prepare("INSERT INTO key_model_aliases(api_key_id,alias_id,model_name) VALUES(?,?,?)")
          .run(id, route.id, input.modelName);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return Response.json({ key: { id, label: input.label, prefix, secret, model_name: input.modelName || route?.name || null } }, { status: 201 });
  } catch (error) { return jsonError(error); }
}
