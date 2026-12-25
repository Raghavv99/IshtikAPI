import { getUser } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export async function GET() {
  try {
    const user = await getUser();
    return Response.json({ user });
  } catch (error) { return jsonError(error); }
}
