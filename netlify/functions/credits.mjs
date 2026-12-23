import { logAccess } from "../lib/access.mjs";
import { requireAdmin } from "../lib/guard.mjs";
import { json, noDb, dbError } from "../lib/http.mjs";
import { dbEnabled, rest, dailyLimit } from "../lib/db.mjs";

// 日ごと（日本時間）のクレジット使用量（Supabase の credit_daily() で集計）
export default async (req, context) => {
  const { res } = await requireAdmin(req, context, "credits_view");
  if (res) return res;
  await logAccess(req, context, "credits_view");
  if (!dbEnabled()) return noDb();
  try {
    const days = await rest("rpc/credit_daily", { method: "POST", body: {} });
    return json(200, { days: days || [], limit: await dailyLimit() });
  } catch (e) {
    return dbError("使用量を読み込めませんでした。");
  }
};

export const config = { path: "/api/credits" };
