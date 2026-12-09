import { isLoggedIn, unauthorized, json } from "../lib/auth.mjs";
import { dbEnabled, rest } from "../lib/db.mjs";

// 声かけ数（転職・人間関係の Threads アカウントが、他人の投稿やコメントへ自分から声をかけた数）。
// 集計は threads-bot の夜間処理（scripts/hrnp/outreach_log.py）が毎晩 app_settings の outreach_summary に書く。
// ここは読むだけ。1件ずつの中身・判定基準・返信先リンクの入力は threads-bot の「声かけ記録」ページ（page_url）にある。
export default async (req) => {
  if (!isLoggedIn(req)) return unauthorized();
  if (!dbEnabled()) return json(503, { error: "no_db", message: "データベースが設定されていません。" });
  try {
    const rows = await rest("app_settings?select=value,updated_at&key=eq.outreach_summary");
    if (!rows || !rows[0]) return json(404, { error: "no_data", message: "まだ集計がありません（threads-bot の夜間処理が初めて動くと表示されます）。" });
    return json(200, rows[0].value);
  } catch (e) {
    return json(502, { error: "db_error", message: "声かけ数を読み込めませんでした。" });
  }
};

export const config = { path: "/api/outreach" };
