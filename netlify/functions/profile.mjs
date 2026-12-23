import { logAccess } from "../lib/access.mjs";
import { requireUser, ownerFilter } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, badRequest, isUsername } from "../lib/http.mjs";
import { throkGet, throkError } from "../lib/throk.mjs";
import { overBudget, recordUsage } from "../lib/budget.mjs";
import { dbEnabled, rest, upsert } from "../lib/db.mjs";

// POST { username, refresh? }：投稿者のプロフィール（自己紹介・リンク・フォロワー数）
// 保存済みならクレジットを使わずに返し、無ければ取りに行く（1クレジット）
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context, "profile");
  if (res) return res;
  const body = await readJson(req);
  const username = String(body.username || "");
  if (!isUsername(username)) return badRequest("ユーザー名が正しくありません。");
  const who = encodeURIComponent(username);
  await logAccess(req, context, "profile");

  if (dbEnabled() && !body.refresh) {
    try {
      const [row] = await rest(`authors?select=username,full_name,biography,bio_links,follower_count,profile_checked_at&${ownerFilter(owner)}&username=eq.${who}`);
      if (row && row.profile_checked_at) return json(200, { profile: row, cached: true });
    } catch (e) {}
  }
  const blocked = await overBudget(1);
  if (blocked) return blocked;
  try {
    const data = await throkGet(`/user/${who}`, { num_threads: 0, num_replies: 0 });
    await recordUsage("live", data, owner);
    const u = data.user || {};
    const profile = {
      username, full_name: u.full_name || null, biography: u.biography || null,
      bio_links: u.bio_links ?? null, follower_count: Number.isFinite(u.follower_count) ? u.follower_count : null,
      profile_checked_at: new Date().toISOString(),
    };
    if (dbEnabled()) {
      try { await upsert("authors", "owner,username", [{ owner, ...profile }], { merge: true }); } catch (e) {}
    }
    return json(200, { profile, cached: false });
  } catch (e) {
    return throkError(e);
  }
};

export const config = { path: "/api/profile" };
