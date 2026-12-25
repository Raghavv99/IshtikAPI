import { getCloudflareEnv } from "@/lib/db";
import { HttpError } from "@/lib/http";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getAppUrl(): Promise<string> {
  const cfEnv = await getCloudflareEnv();
  const raw = (cfEnv.APP_URL ?? process.env.APP_URL ?? "").trim();
  if (!raw) return "http://localhost:3000";
  try {
    return new URL(raw).toString().replace(/\/+$/, "");
  } catch {
    return "http://localhost:3000";
  }
}

export async function getEncryptionKeyRaw(): Promise<string> {
  const cfEnv = await getCloudflareEnv();
  const configured = (cfEnv.ENCRYPTION_KEY ?? process.env.ENCRYPTION_KEY ?? "").trim();
  if (configured) return configured;

  if (process.env.NODE_ENV === "production") {
    throw new HttpError(
      500,
      "ENCRYPTION_KEY secret is not configured. Set a 64-character hex secret with: npx wrangler secret put ENCRYPTION_KEY",
      "configuration_error",
    );
  }

  // Dev-only in-memory fallback so local preview boots before secrets are set.
  const globalForKey = globalThis as typeof globalThis & { __ishtikDevEncryptionKey?: string };
  if (!globalForKey.__ishtikDevEncryptionKey) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    globalForKey.__ishtikDevEncryptionKey = toHex(bytes);
    console.warn("[Ishtik] ENCRYPTION_KEY is not set — using an ephemeral in-memory dev key.");
  }
  return globalForKey.__ishtikDevEncryptionKey;
}
