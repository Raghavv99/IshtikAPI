import { NextResponse } from "next/server";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(public status: number, message: string, public type = "api_error") {
    super(message);
  }
}

export function jsonError(error: unknown): NextResponse {
  if (error instanceof ZodError) {
    return NextResponse.json({ error: { type: "invalid_request_error", message: error.issues[0]?.message ?? "Invalid request" } }, { status: 400 });
  }
  if (error instanceof HttpError) {
    return NextResponse.json({ error: { type: error.type, message: error.message } }, { status: error.status });
  }
  console.error("Unhandled API error", error);
  return NextResponse.json({ error: { type: "internal_error", message: "An unexpected server error occurred" } }, { status: 500 });
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Request body must be valid JSON", "invalid_request_error");
  }
}
