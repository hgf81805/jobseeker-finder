import { logAccess } from "../lib/access.mjs";
import { requireUser } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, badRequest, clampInt, cleanKeywords } from "../lib/http.mjs";
import { throkGet, throkError } from "../lib/throk.mjs";
import { overBudget, recordUsage } from "../lib/budget.mjs";

// POST { keywords, days, size, page, since?, details? }：投稿を検索する（元投稿だけ・日本語）
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context, "search");
  if (res) return res;
  const body = await readJson(req);
  const keywords = cleanKeywords(body.keywords);
  if (!keywords.length) return badRequest("キーワードを1つ以上入れてください。");
  const size = clampInt(body.size, 1, 30, 30);
  const page = clampInt(body.page, 1, 3, 1);
  if (page === 1) await logAccess(req, context, "search"); // 1回の検索につき1件
  // 期間の始まり。前回の検索日時（since）が期間内なら、そこから後だけを取る
  const days = clampInt(body.days, 1, 7, 5);
  const windowStart = Math.floor(Date.now() / 1000) - days * 24 * 3600;
  const since = parseInt(body.since, 10);
  const from = Number.isNaN(since) ? windowStart : Math.max(windowStart, since);
  const details = body.details === true;
  const blocked = await overBudget(size * (details ? 2 : 1));
  if (blocked) return blocked;
  try {
    const data = await throkGet("/post/search", {
      keywords,
      language: "ja",
      post_type: "thread", // 返信は除き、元投稿だけ（常に）
      from_timestamp: from,
      sort: "replies:asc",
      size,
      page,
      include_details: details,
    });
    await recordUsage("search", data, owner);
    return json(200, data);
  } catch (e) {
    return throkError(e);
  }
};

export const config = { path: "/api/search" };
