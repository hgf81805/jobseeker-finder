import { logAccess } from "../lib/access.mjs";
import { requireAdmin } from "../lib/guard.mjs";
import { json, readJson, badRequest, noDb, dbError, cleanName } from "../lib/http.mjs";
import { dbEnabled, rest, upsert, deleteRows } from "../lib/db.mjs";

// GET：アクセス記録の新しい順の一覧（最大500件）、IPアドレスごとのまとめ、登録した利用者名
// POST {ip, name}：IPアドレスに利用者名を登録する（name を空にすると登録を消す）
export default async (req, context) => {
  const { res } = await requireAdmin(req, context, "access_view");
  if (res) return res;
  if (!dbEnabled()) return noDb();
  if (req.method === "POST") {
    const body = await readJson(req);
    const ip = String(body.ip || "").trim();
    if (!/^[0-9A-Fa-f:.]{3,45}$/.test(ip)) return badRequest("IPアドレスが正しくありません。");
    const name = cleanName(body.name, 40);
    await logAccess(req, context, "ip_name");
    try {
      if (name) await upsert("ip_names", "ip", [{ ip, name, updated_at: new Date().toISOString() }], { merge: true });
      else await deleteRows(`ip_names?ip=eq.${encodeURIComponent(ip)}`);
      return json(200, { ip, name });
    } catch (e) {
      return dbError("利用者名を保存できませんでした。");
    }
  }
  await logAccess(req, context, "access_view");
  try {
    const [rows, summary, names] = await Promise.all([
      rest("access_log?select=at,ip,action,ok,owner,user_agent&order=at.desc&limit=500"),
      rest("rpc/access_summary", { method: "POST", body: {} }),
      rest("ip_names?select=ip,name"),
    ]);
    const nameMap = Object.fromEntries((names || []).map(n => [n.ip, n.name]));
    return json(200, { rows: rows || [], summary: summary || [], names: nameMap });
  } catch (e) {
    return dbError("アクセス記録を読み込めませんでした。");
  }
};

export const config = { path: "/api/access" };
