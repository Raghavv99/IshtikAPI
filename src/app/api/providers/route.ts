import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { decrypt, encrypt } from "@/lib/crypto";
import { db } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { providerSchema } from "@/lib/schemas";
import { providerBaseUrl } from "@/lib/router";

export async function GET() {
  try {
    const user = await requireUser();
    const records = db.prepare("SELECT id,name,kind,base_url,enabled,created_at,encrypted_key FROM providers WHERE user_id=? ORDER BY created_at DESC")
      .all(user.id) as { id: string; name: string; kind: string; base_url: string | null; enabled: number; created_at: string; encrypted_key: string }[];
    const providers = records.map(({ encrypted_key, ...provider }) => ({ ...provider, key_hint: `••••${decrypt(encrypted_key).slice(-4)}` }));
    return Response.json({ providers });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const input = providerSchema.parse(await readJson(request));
    try { providerBaseUrl(input.kind, input.baseUrl || null); }
    catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid provider base URL", "invalid_request_error"); }
    const id = randomUUID();
    db.prepare("INSERT INTO providers(id,user_id,name,kind,base_url,encrypted_key) VALUES(?,?,?,?,?,?)")
      .run(id, user.id, input.name, input.kind, input.baseUrl || null, encrypt(input.apiKey));
    return Response.json({ provider: { id, name: input.name, kind: input.kind, base_url: input.baseUrl || null, enabled: 1 } }, { status: 201 });
  } catch (error) { return jsonError(error); }
}
