import { currentUser, unauthorized, json, readJson } from "../lib/auth.mjs";
import { dbEnabled, rest } from "../lib/db.mjs";
import { lineEnabled, buildSearchMessage, sendLine } from "../lib/notify.mjs";

const int = v => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);

// 検索1回分の履歴と、表示した投稿（候補）と、存在確認で外れた投稿（業者・削除済み）を保存する
export default async (req, context) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const owner = currentUser(req);
  if (!owner) return unauthorized();
  const { search = {}, items = [], skipped = [] } = await readJson(req);
  // 検索のたびに LINE へ通知（保存の成否に関係なく送る）
  if (lineEnabled()) {
    const s = {
      keywords: (Array.isArray(search.keywords) ? search.keywords : []).map(String).slice(0, 30),
      days: int(search.days), maxReplies: int(search.maxReplies),
      shown: int(search.shown), excluded: int(search.excluded), credits: int(search.credits),
    };
    const task = buildSearchMessage({ req, context, owner, search: s }).then(sendLine).catch(() => {});
    if (context && typeof context.waitUntil === "function") context.waitUntil(task); else await task;
  }
  if (!dbEnabled()) return json(200, { saved: false });
  try {
    const [row] = await rest("searches", {
      method: "POST",
      prefer: "return=representation",
      body: {
        owner,
        // 同じキーワードの前回の検索を探せるように、並べ替えて保存する
        keywords: (Array.isArray(search.keywords) ? search.keywords : []).map(String).slice(0, 30).sort(),
        days: int(search.days), max_replies: int(search.maxReplies),
        fetched: int(search.fetched), shown: int(search.shown), excluded: int(search.excluded), credits: int(search.credits),
      },
    });
    const posts = (Array.isArray(items) ? items : []).slice(0, 10)
      .filter(i => i && /^[A-Za-z0-9_-]{5,20}$/.test(String(i.code)) && /^https:\/\/(www\.)?threads\.(com|net)\//.test(String(i.url)));
    const authors = [...new Map(posts.filter(p => p.username).map(p => [p.username, { owner, username: String(p.username), full_name: p.full_name ? String(p.full_name) : null }])).values()];
    if (authors.length) await rest("authors?on_conflict=owner,username", { method: "POST", prefer: "resolution=ignore-duplicates,return=minimal", body: authors });
    if (posts.length) {
      await rest("candidates?on_conflict=owner,code", {
        method: "POST",
        prefer: "resolution=ignore-duplicates,return=minimal",
        body: posts.map(p => ({
          owner, code: String(p.code), url: String(p.url), caption: p.caption ? String(p.caption).slice(0, 2000) : null,
          posted_at: p.posted_at ? new Date(int(p.posted_at) * 1000).toISOString() : null,
          username: p.username ? String(p.username) : null, search_id: row.id,
          reply_count: p.reply_count != null && Number.isFinite(Number(p.reply_count)) ? Math.max(0, Math.round(Number(p.reply_count))) : null, like_count: p.like_count != null && Number.isFinite(Number(p.like_count)) ? Math.max(0, Math.round(Number(p.like_count))) : null,
        })),
      });
    }
    const skips = (Array.isArray(skipped) ? skipped : []).slice(0, 30)
      .filter(s => s && /^[A-Za-z0-9_-]{5,20}$/.test(String(s.code)) && ["vendor", "deleted"].includes(s.reason))
      .map(s => ({ owner, code: String(s.code), reason: s.reason, username: s.username ? String(s.username).slice(0, 40) : null }));
    if (skips.length) await rest("skipped_posts?on_conflict=owner,code", { method: "POST", prefer: "resolution=ignore-duplicates,return=minimal", body: skips });
    return json(200, { saved: true });
  } catch (e) {
    return json(200, { saved: false });
  }
};

export const config = { path: "/api/record" };
