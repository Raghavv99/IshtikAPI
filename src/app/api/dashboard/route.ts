import { requireUser } from "@/lib/auth";
import { dbAll, dbGet } from "@/lib/db";
import { jsonError } from "@/lib/http";

export async function GET() {
  try {
    const user = await requireUser();
    const [metrics, activeAliases, activeProviders, logs] = await Promise.all([
      dbGet(
        `SELECT COUNT(*) AS requests,COALESCE(SUM(input_tokens),0) AS input_tokens,
         COALESCE(SUM(output_tokens),0) AS output_tokens,COALESCE(SUM(estimated_cost),0) AS estimated_cost,
         COALESCE(AVG(latency_ms),0) AS avg_latency
         FROM usage_logs WHERE user_id=? AND created_at>=datetime('now','-30 days')`,
        user.id,
      ),
      dbGet("SELECT COUNT(*) AS count FROM aliases WHERE user_id=? AND enabled=1", user.id),
      dbGet("SELECT COUNT(*) AS count FROM providers WHERE user_id=? AND enabled=1", user.id),
      dbAll(
        "SELECT id,alias,target_model,provider,status,input_tokens,output_tokens,latency_ms,created_at FROM usage_logs WHERE user_id=? ORDER BY created_at DESC LIMIT 12",
        user.id,
      ),
    ]);
    return Response.json({ metrics, activeAliases, activeProviders, logs });
  } catch (error) { return jsonError(error); }
}
