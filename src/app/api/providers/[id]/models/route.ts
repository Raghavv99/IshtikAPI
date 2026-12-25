import { requireUser } from "@/lib/auth";
import { decrypt } from "@/lib/crypto";
import { dbGet } from "@/lib/db";
import { HttpError, jsonError } from "@/lib/http";
import { assertSafeProviderDestination, providerBaseUrl } from "@/lib/router";

type Provider = { kind: string; base_url: string | null; encrypted_key: string };
type ModelRecord = { id?: string; name?: string; display_name?: string; displayName?: string };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await context.params;
    const provider = await dbGet<Provider>(
      "SELECT kind,base_url,encrypted_key FROM providers WHERE id=? AND user_id=?",
      id, user.id,
    );
    if (!provider) throw new HttpError(404, "Provider not found");

    const key = await decrypt(provider.encrypted_key);
    const base = providerBaseUrl(provider.kind, provider.base_url);
    const models = new Map<string, { id: string; name: string }>();
    let pageToken = "";
    let after = "";

    for (let page = 0; page < 20; page += 1) {
      const url = new URL(`${base}/models`);
      const headers: Record<string, string> = {};
      if (provider.kind === "anthropic") {
        url.searchParams.set("limit", "1000");
        if (pageToken) url.searchParams.set("after_id", pageToken);
        headers["x-api-key"] = key;
        headers["anthropic-version"] = "2023-06-01";
      } else if (provider.kind === "gemini") {
        url.searchParams.set("pageSize", "1000");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        url.searchParams.set("key", key);
      } else {
        url.searchParams.set("limit", "100");
        if (after) url.searchParams.set("after", after);
        headers.Authorization = `Bearer ${key}`;
      }

      if (provider.kind === "custom") await assertSafeProviderDestination(url.toString());
      let response: Response;
      try {
        response = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(15000),
          redirect: "error",
        });
      } catch {
        throw new HttpError(502, "Could not reach the provider model catalog", "upstream_error");
      }
      if (!response.ok) throw new HttpError(502, `Provider returned HTTP ${response.status} while listing models`, "upstream_error");

      let result: { data?: ModelRecord[]; models?: ModelRecord[]; has_more?: boolean; last_id?: string; nextPageToken?: string };
      try {
        result = await response.json() as typeof result;
      } catch {
        throw new HttpError(502, "Provider returned an invalid model catalog", "upstream_error");
      }
      if (!result || typeof result !== "object") throw new HttpError(502, "Provider returned an invalid model catalog", "upstream_error");

      const records = provider.kind === "gemini" ? result.models ?? [] : result.data ?? [];
      for (const model of records) {
        const modelId = (model.id ?? model.name ?? "").replace(/^models\//, "");
        if (modelId) models.set(modelId, { id: modelId, name: model.display_name ?? model.displayName ?? modelId });
      }

      if (provider.kind === "gemini" && result.nextPageToken) {
        pageToken = result.nextPageToken;
      } else if (provider.kind === "anthropic" && result.has_more && records.length) {
        pageToken = records[records.length - 1].id ?? "";
      } else if (provider.kind !== "gemini" && provider.kind !== "anthropic" && result.has_more && result.last_id) {
        after = result.last_id;
      } else {
        break;
      }
    }

    return Response.json({ models: [...models.values()].sort((a, b) => a.id.localeCompare(b.id)) });
  } catch (error) {
    return jsonError(error);
  }
}
