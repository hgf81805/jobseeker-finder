import { logAccess } from "../lib/access.mjs";
import { requireAdmin } from "../lib/guard.mjs";
import { json, methodNotAllowed } from "../lib/http.mjs";
import { lineEnabled, sendLine } from "../lib/notify.mjs";

// LINE 通知のテスト送信（メインアカウントだけ・/up の画面から）
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { res } = await requireAdmin(req, context);
  if (res) return res;
  await logAccess(req, context, "notify_test");
  if (!lineEnabled()) return json(400, { error: "not_configured", message: "LINE の設定（LINE_CHANNEL_TOKEN と LINE_NOTIFY_TO）が Netlify にまだありません。入れたあと、公開し直してください。" });
  const ok = await sendLine("✅ ポスト検索：LINE通知のテストです。これが届いていれば、検索のたびに通知が来ます。");
  return ok ? json(200, { ok: true, message: "テスト通知を送りました。LINE を確認してください。" })
    : json(502, { error: "line_error", message: "LINE に送れませんでした。トークンとユーザーIDが正しいか、公式アカウントを友だち追加しているか確認してください。" });
};

export const config = { path: "/api/notify-test" };
