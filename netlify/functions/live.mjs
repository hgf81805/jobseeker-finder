import { logAccess } from "../lib/access.mjs";
import { requireUser } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, badRequest, asArray, isCode } from "../lib/http.mjs";
import { throkGet, throkError } from "../lib/throk.mjs";
import { overBudget, recordUsage } from "../lib/budget.mjs";
import { dbEnabled, upsert } from "../lib/db.mjs";

// POST { codes }：投稿がまだ表示されるか確かめる（1件3クレジット）。消えていた投稿は覚えておく
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context, "live_check");
  if (res) return res;
  const body = await readJson(req);
  const codes = asArray(body.codes).map(c => String(c).trim()).filter(isCode).slice(0, 10);
  if (!codes.length) return badRequest("投稿コードがありません。");
  await logAccess(req, context, "live_check");
  const blocked = await overBudget(codes.length * 3);
  if (blocked) return blocked;
  try {
    const data = await throkGet("/live/posts", { codes });
    await recordUsage("live", data, owner);
    const gone = asArray(data.content).filter(r => r && r.success === false && r.post_code)
      .map(r => ({ owner, code: String(r.post_code), reason: "deleted" }));
    if (gone.length && dbEnabled()) {
      try { await upsert("skipped_posts", "owner,code", gone); } catch (e) {}
    }
    return json(200, data);
  } catch (e) {
    return throkError(e);
  }
};

export const config = { path: "/api/live" };
