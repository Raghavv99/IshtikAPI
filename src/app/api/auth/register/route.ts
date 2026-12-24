import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/crypto";
import { createSession } from "@/lib/auth";
import { HttpError, jsonError, readJson } from "@/lib/http";

const schema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(12, "Password must be at least 12 characters").max(128),
});

export async function POST(request: Request) {
  try {
    const body = schema.parse(await readJson(request));
    const id = randomUUID();
    try {
      db.prepare("INSERT INTO users(id,email,password_hash) VALUES(?,?,?)").run(id, body.email, hashPassword(body.password));
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE")) throw new HttpError(409, "An account with this email already exists");
      throw error;
    }
    await createSession(id);
    return Response.json({ user: { id, email: body.email } }, { status: 201 });
  } catch (error) { return jsonError(error); }
}
