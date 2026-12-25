import { z } from "zod";
import { dbGet } from "@/lib/db";
import { verifyPassword } from "@/lib/crypto";
import { assertSameOrigin, createSession } from "@/lib/auth";
import { HttpError, jsonError, readJson } from "@/lib/http";

const schema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) });

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = schema.parse(await readJson(request));
    const account = await dbGet<{ id: string; email: string; password_hash: string }>(
      "SELECT id,email,password_hash FROM users WHERE email=?",
      body.email.toLowerCase(),
    );
    if (!account || !verifyPassword(body.password, account.password_hash)) {
      throw new HttpError(401, "Email or password is incorrect", "authentication_error");
    }
    await createSession(account.id, request);
    return Response.json({ user: { id: account.id, email: account.email } });
  } catch (error) { return jsonError(error); }
}
