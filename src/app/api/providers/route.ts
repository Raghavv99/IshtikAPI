import { assertSameOrigin, requireUser } from "@/lib/auth";
import { decrypt, encrypt } from "@/lib/crypto";
import { dbAll, dbRun } from "@/lib/db";
import { HttpError, jsonError, readJson } from "@/lib/http";
import { providerSchema } from "@/lib/schemas";
import { providerBaseUrl } from "@/lib/router";

export async function GET() {
  try {
    const user = await requireUser();
    const records = await dbAll<{
      id: string; name: string; kind: string; base_url: string | null; enabled: number; created_at: string; encrypted_key: string;
    }>(
      "SELECT id,name,kind,base_url,enabled,created_at,encrypted_key FROM providers WHERE user_id=? ORDER BY created_at DESC",
      user.id,
    );
    const providers = await Promise.all(
      records.map(async ({ encrypted_key, ...provider }) => {
        try {
          const decrypted = await decrypt(encrypted_key);
          return { ...provider, key_hint: `••••${decrypted.slice(-4)}` };
        } catch {
          return { ...provider, key_hint: "••••unreadable" };
        }
      }),
    );
    return Response.json({ providers });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const input = providerSchema.parse(await readJson(request));
    try { providerBaseUrl(input.kind, input.baseUrl || null); }
    catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid provider base URL", "invalid_request_error"); }
    const id = crypto.randomUUID();
    const encryptedKey = await encrypt(input.apiKey);
    await dbRun(
      "INSERT INTO providers(id,user_id,name,kind,base_url,encrypted_key) VALUES(?,?,?,?,?,?)",
      id, user.id, input.name, input.kind, input.baseUrl || null, encryptedKey,
    );
    return Response.json({ provider: { id, name: input.name, kind: input.kind, base_url: input.baseUrl || null, enabled: 1 } }, { status: 201 });
  } catch (error) { return jsonError(error); }
}
