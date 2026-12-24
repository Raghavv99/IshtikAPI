import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { hashToken } from "@/lib/crypto";
import { HttpError } from "@/lib/http";

const COOKIE = "ishtik_session";
export type User = { id: string; email: string };

export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .run(hashToken(token), userId, new Date(Date.now() + 30 * 86400000).toISOString());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
    path: "/", maxAge: 30 * 86400,
  });
}

export async function getUser(): Promise<User | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const session = db.prepare(`
    SELECT users.id, users.email, sessions.token_hash FROM sessions
    JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires_at>?
  `).get(hashToken(token), new Date().toISOString()) as (User & { token_hash: string }) | undefined;
  if (!session) return null;
  return { id: session.id, email: session.email };
}

export async function requireUser(): Promise<User> {
  const user = await getUser();
  if (!user) throw new HttpError(401, "Please sign in to continue", "authentication_error");
  return user;
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hashToken(token));
  jar.delete(COOKIE);
}
