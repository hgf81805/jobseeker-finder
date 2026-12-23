import Anthropic from "@anthropic-ai/sdk";
import { requireUser, ownerFilter } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, asArray, isCode } from "../lib/http.mjs";
import { dbEnabled, rest, upsert, inList } from "../lib/db.mjs";
import { aiEnabled, analyzePosts } from "../lib/insights.mjs";

const FIELDS = "code,is_seeker,stage,job,area,worries,summary,distress,work_style,age_group,openness";

function aiErrorMessage(e) {
  if (e instanceof Anthropic.AuthenticationError) return "AIのAPIキーが正しくありません（ANTHROPIC_API_KEY を確認してください）。";
  if (e instanceof Anthropic.RateLimitError) return "AIの利用が混み合っています。少し待ってからもう一度お試しください。";
  if (e instanceof Anthropic.APIError) return `AIの読み取りでエラーが起きました（${e.status}）。`;
  return "AIの読み取りに失敗しました。時間をおいてもう一度お試しください。";
}

// POST { posts: [{code, caption, username, full_name}], cachedOnly? }
// 保存済みの読み取り結果を返し、無い投稿だけ AI で読み取って保存する（同じ投稿は二度分析しない）
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context);
  if (res) return res;
  const body = await readJson(req);
  const posts = asArray(body.posts).filter(p => p && isCode(p.code)).slice(0, 30);
  if (!posts.length) return json(200, { insights: {}, enabled: aiEnabled() });

  const insights = {};
  if (dbEnabled()) {
    try {
      const rows = await rest(`post_insights?select=${FIELDS}&${ownerFilter(owner)}&code=in.${encodeURIComponent(inList(posts.map(p => p.code)))}`);
      for (const r of asArray(rows)) insights[r.code] = r;
    } catch (e) {}
  }
  const missing = posts.filter(p => !insights[p.code] && p.caption);
  if (body.cachedOnly || !missing.length) return json(200, { insights, enabled: aiEnabled() });
  // APIキーが無いときは、Claude Code が定期的に読み取って保存した結果だけを返す
  if (!aiEnabled()) return json(200, { insights, enabled: false, pending: missing.length, message: `AIの読み取りは自動で行われます（毎日6時〜翌2時の毎時0分）。まだの${missing.length}件は、あとで付きます。` });

  try {
    // 10件ずつまとめて読み取る
    for (let i = 0; i < missing.length; i += 10) {
      const results = await analyzePosts(missing.slice(i, i + 10));
      for (const r of results) insights[r.code] = r;
      if (results.length && dbEnabled()) {
        try { await upsert("post_insights", "owner,code", results.map(r => ({ ...r, owner })), { merge: true }); } catch (e) {}
      }
    }
    return json(200, { insights, enabled: true });
  } catch (e) {
    return json(200, { insights, enabled: true, error: "ai_error", message: aiErrorMessage(e) });
  }
};

export const config = { path: "/api/analyze" };
