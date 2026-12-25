import "server-only";
import { cookies } from "next/headers";
import { dbGet, dbRun } from "@/lib/db";
import { hashToken, randomBase64Url } from "@/lib/crypto";
import { HttpError } from "@/lib/http";

const COOKIE = "ishtik_session";
export type User = { id: string; email: string };

function isSecureRequest(request?: Request): boolean {
  if (process.env.NODE_ENV === "production") return true;
  if (!request) return false;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto) return forwardedProto === "https";
  return request.url.startsWith("https://");
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    throw new HttpError(403, "Invalid request origin", "csrf_error");
  }
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const host = request.headers.get("host")?.trim().toLowerCase();
  const expected = forwardedHost || host;
  if (expected && originHost !== expected) {
    throw new HttpError(403, "Cross-origin request rejected", "csrf_error");
  }
}

export async function createSession(userId: string, request?: Request): Promise<void> {
  const token = randomBase64Url(32);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
  await dbRun(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",
    await hashToken(token),
    userId,
    expiresAt,
  );
  await dbRun("DELETE FROM sessions WHERE expires_at<=?", now).catch(() => undefined);
  const secure = isSecureRequest(request);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: secure ? "none" : "lax",
    partitioned: secure,
    path: "/",
    maxAge: 30 * 86400,
  });
}

export async function getUser(): Promise<User | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const session = await dbGet<User & { token_hash: string }>(
    `SELECT users.id, users.email, sessions.token_hash FROM sessions
     JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires_at>?`,
    await hashToken(token),
    new Date().toISOString(),
  );
  if (!session) return null;
  return { id: session.id, email: session.email };
}

export async function requireUser(): Promise<User> {
  const user = await getUser();
  if (!user) throw new HttpError(401, "Please sign in to continue", "authentication_error");
  return user;
}

export async function destroySession(request?: Request): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await dbRun("DELETE FROM sessions WHERE token_hash=?", await hashToken(token));
  const secure = isSecureRequest(request);
  jar.set(COOKIE, "", {
    httpOnly: true,
    secure,
    sameSite: secure ? "none" : "lax",
    partitioned: secure,
    path: "/",
    maxAge: 0,
  });
}
