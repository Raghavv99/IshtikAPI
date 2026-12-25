import { assertSameOrigin, requireUser } from "@/lib/auth";
import { decrypt } from "@/lib/crypto";
import { dbGet } from "@/lib/db";
import { HttpError, jsonError } from "@/lib/http";
import { assertSafeProviderDestination, providerBaseUrl } from "@/lib/router";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await context.params;
    const provider = await dbGet<{ id: string; kind: string; base_url: string | null; encrypted_key: string }>(
      "SELECT id,kind,base_url,encrypted_key FROM providers WHERE id=? AND user_id=?",
      id, user.id,
    );
    if (!provider) throw new HttpError(404, "Provider not found");
    const key = await decrypt(provider.encrypted_key);
    const url = provider.kind === "gemini"
      ? `${providerBaseUrl(provider.kind, provider.base_url)}/models?key=${encodeURIComponent(key)}`
      : `${providerBaseUrl(provider.kind, provider.base_url)}/models`;
    if (provider.kind === "custom") await assertSafeProviderDestination(url);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: provider.kind === "anthropic"
          ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
          : provider.kind === "gemini" ? {} : { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
    } catch { throw new HttpError(502, "Could not reach the provider endpoint", "upstream_error"); }
    if (!response.ok) throw new HttpError(502, `Provider returned HTTP ${response.status}`);
    return Response.json({ ok: true, message: "Connection successful" });
  } catch (error) { return jsonError(error); }
}
