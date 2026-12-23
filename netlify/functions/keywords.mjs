import { logAccess } from "../lib/access.mjs";
import { requireUser } from "../lib/guard.mjs";
import { json, noDb, dbError } from "../lib/http.mjs";
import { dbEnabled, rest } from "../lib/db.mjs";

// キーワードの成績表（Supabase の keyword_report() で集計）
export default async (req, context) => {
  const { owner, res } = await requireUser(req, context, "keywords_view");
  if (res) return res;
  await logAccess(req, context, "keywords_view");
  if (!dbEnabled()) return noDb();
  try {
    const rows = await rest("rpc/keyword_report", { method: "POST", body: { p_owner: owner } });
    return json(200, { rows: rows || [] });
  } catch (e) {
    return dbError("成績表を読み込めませんでした。");
  }
};

export const config = { path: "/api/keywords" };
