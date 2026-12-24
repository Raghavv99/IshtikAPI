import { z } from "zod";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/crypto";
import { createSession } from "@/lib/auth";
import { HttpError, jsonError, readJson } from "@/lib/http";

const schema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) });

export async function POST(request: Request) {
  try {
    const body = schema.parse(await readJson(request));
    const account = db.prepare("SELECT id,email,password_hash FROM users WHERE email=?").get(body.email.toLowerCase()) as
      { id: string; email: string; password_hash: string } | undefined;
    if (!account || !verifyPassword(body.password, account.password_hash)) throw new HttpError(401, "Email or password is incorrect", "authentication_error");
    await createSession(account.id);
    return Response.json({ user: { id: account.id, email: account.email } });
  } catch (error) { return jsonError(error); }
}
