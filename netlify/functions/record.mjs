import { requireUser } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, asArray, isCode, isThreadsUrl, toInt, countOrNull, epochToIso, captionOrNull } from "../lib/http.mjs";
import { dbEnabled, rest, upsert } from "../lib/db.mjs";
import { lineEnabled, buildSearchMessage, sendLine } from "../lib/notify.mjs";

// 検索1回分の履歴と、表示した投稿（候補）と、存在確認で外れた投稿（業者・削除済み）を保存する
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context);
  if (res) return res;
  const { search = {}, items = [], skipped = [] } = await readJson(req);
  const keywords = asArray(search.keywords).map(String).slice(0, 30);
  // 検索のたびに LINE へ通知（保存の成否に関係なく送る）
  if (lineEnabled()) {
    const s = {
      keywords,
      days: toInt(search.days), maxReplies: toInt(search.maxReplies),
      shown: toInt(search.shown), excluded: toInt(search.excluded), credits: toInt(search.credits),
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
        keywords: [...keywords].sort(),
        days: toInt(search.days), max_replies: toInt(search.maxReplies),
        fetched: toInt(search.fetched), shown: toInt(search.shown), excluded: toInt(search.excluded), credits: toInt(search.credits),
      },
    });
    const posts = asArray(items).slice(0, 10).filter(i => i && isCode(i.code) && isThreadsUrl(i.url));
    const authors = [...new Map(posts.filter(p => p.username)
      .map(p => [p.username, { owner, username: String(p.username), full_name: p.full_name ? String(p.full_name) : null }])).values()];
    if (authors.length) await upsert("authors", "owner,username", authors);
    if (posts.length) {
      await upsert("candidates", "owner,code", posts.map(p => ({
        owner, code: String(p.code), url: String(p.url), caption: captionOrNull(p.caption),
        posted_at: epochToIso(p.posted_at),
        username: p.username ? String(p.username) : null, search_id: row.id,
        reply_count: countOrNull(p.reply_count), like_count: countOrNull(p.like_count),
      })));
    }
    const skips = asArray(skipped).slice(0, 30)
      .filter(s => s && isCode(s.code) && ["vendor", "deleted"].includes(s.reason))
      .map(s => ({ owner, code: String(s.code), reason: s.reason, username: s.username ? String(s.username).slice(0, 40) : null }));
    if (skips.length) await upsert("skipped_posts", "owner,code", skips);
    return json(200, { saved: true });
  } catch (e) {
    return json(200, { saved: false });
  }
};

export const config = { path: "/api/record" };
