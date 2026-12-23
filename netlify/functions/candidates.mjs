import { logAccess } from "../lib/access.mjs";
import { requireUser, ownerFilter } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, badRequest, noDb, dbError, isCode, isUsername, isThreadsUrl, positiveId, countOrNull, epochToIso, captionOrNull } from "../lib/http.mjs";
import { dbEnabled, rest, upsert, patchRows, deleteRows } from "../lib/db.mjs";

const STATUSES = ["new", "contacted", "replied", "meeting", "won", "skip", "vendor"];
const PER_PAGE = 50;
const LIST_FIELDS = "code,url,caption,posted_at,username,found_at,status,contacted_at,note,reply_count,like_count,authors(full_name,biography,bio_links,follower_count,profile_checked_at)";

// GET：候補一覧（?status= ?label= ?page= で絞り込み・50件ずつ）／PATCH：進み具合とメモの更新
// POST：除外した投稿に印を付ける（候補一覧に無ければ投稿ごと登録、status "none" で登録を取り消す）
export default async (req, context) => {
  const { owner, res } = await requireUser(req, context, "list");
  if (res) return res;
  if (!dbEnabled()) return noDb();
  const mine = ownerFilter(owner); // ログイン中のアカウントのデータだけを読み書きする
  // 投稿者の業者フラグ・最後の声かけ日時を書き換える
  const updateAuthor = (username, patch) => patchRows(`authors?${mine}&username=eq.${encodeURIComponent(username)}`, patch);
  try {
    await logAccess(req, context, req.method === "GET" ? "list" : "mark");
    if (req.method === "GET") return json(200, await list(mine, new URL(req.url).searchParams));
    if (req.method === "PATCH") return await update(mine, await readJson(req), updateAuthor);
    if (req.method === "POST") return await mark(owner, mine, await readJson(req), updateAuthor);
    return methodNotAllowed();
  } catch (e) {
    const hint = e.status === 401 || e.status === 403 ? "（Supabase のキーが正しくない可能性があります。service_role／secret キーか確認してください）"
      : e.status === 404 ? "（SUPABASE_URL かテーブルの作成を確認してください）" : "";
    return dbError(`データベースの読み書きに失敗しました。${hint} 詳細：${e.detail || e.message}`);
  }
};

// つぶやいた時間の新しい順に、50件ずつ
async function list(mine, params) {
  const status = params.get("status");
  const filter = status === "not_vendor" ? "&status=not.in.(vendor,contacted,skip)" : STATUSES.includes(status) ? `&status=eq.${status}` : "";
  // ラベルで絞り込むときは、付いているラベルの表示（lbl）とは別に絞り込み用（flt）を内部結合する
  const labelId = positiveId(params.get("label"));
  const labelSel = `,lbl:candidate_labels(label_id)${labelId ? ",flt:candidate_labels!inner(label_id)" : ""}`;
  const labelFilter = labelId ? `&flt.label_id=eq.${labelId}` : "";
  const page = Math.max(1, parseInt(params.get("page"), 10) || 1);
  const { data, total } = await rest(
    `candidates?select=${LIST_FIELDS}${labelSel}&order=posted_at.desc.nullslast,found_at.desc&limit=${PER_PAGE}&offset=${(page - 1) * PER_PAGE}&${mine}${filter}${labelFilter}`,
    { withCount: true });
  const items = (data || []).map(({ lbl, flt, ...c }) => ({ ...c, labels: (lbl || []).map(l => l.label_id) }));
  return { items, total, page, perPage: PER_PAGE };
}

// 進み具合（声かけ済・業者など）とメモを変える
async function update(mine, body, updateAuthor) {
  const code = String(body.code || "");
  if (!isCode(code)) return badRequest("投稿コードが正しくありません。");
  const patch = { updated_at: new Date().toISOString() };
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return badRequest("進み具合の値が正しくありません。");
    patch.status = body.status;
    if (body.status === "contacted") patch.contacted_at = patch.updated_at;
  }
  if (body.note !== undefined) patch.note = String(body.note).slice(0, 1000);
  const [before] = patch.status !== undefined ? await rest(`candidates?select=status&${mine}&code=eq.${code}`) : [];
  const [row] = await rest(`candidates?${mine}&code=eq.${code}`, { method: "PATCH", prefer: "return=representation", body: patch });
  if (row && row.username) {
    if (patch.status === "vendor") {
      // 業者マーク：この投稿者の他の投稿も、次の検索から外す
      await updateAuthor(row.username, { is_vendor: true });
    } else if (patch.status === "contacted") {
      await updateAuthor(row.username, { last_contacted_at: patch.updated_at });
    } else if (patch.status !== undefined && before && before.status === "vendor") {
      // 業者マークの取り消し：投稿者の業者フラグと、覚えていた「業者」の投稿を解除する
      await updateAuthor(row.username, { is_vendor: false });
      await deleteRows(`skipped_posts?${mine}&username=eq.${encodeURIComponent(row.username)}&reason=eq.vendor`);
    }
  }
  return json(200, { item: row || null });
}

// 検索結果の「除外した投稿」に「対象外」「業者」の印を付ける・取り消す
async function mark(owner, mine, body, updateAuthor) {
  const post = body.post || {};
  const code = String(post.code || "");
  if (!isCode(code)) return badRequest("投稿コードが正しくありません。");
  const username = isUsername(post.username) ? String(post.username) : null;
  const [before] = await rest(`candidates?select=status,username&${mine}&code=eq.${code}`);
  const wasVendor = !!(before && before.status === "vendor");
  if (body.status === "none") {
    if (before) await deleteRows(`candidates?${mine}&code=eq.${code}`);
    const who = (before && before.username) || username;
    if (wasVendor && who) await updateAuthor(who, { is_vendor: false });
    return json(200, { item: null });
  }
  if (!["skip", "vendor"].includes(body.status)) return badRequest("印の値が正しくありません。");
  if (username) {
    await upsert("authors", "owner,username", [{ owner, username, full_name: post.full_name ? String(post.full_name) : null }]);
  }
  const [row] = await upsert("candidates", "owner,code", [{
    owner, code,
    url: isThreadsUrl(post.url) ? String(post.url) : `https://www.threads.com/t/${code}`,
    caption: captionOrNull(post.caption),
    posted_at: epochToIso(post.posted_at),
    username: username || (before && before.username) || null,
    status: body.status, updated_at: new Date().toISOString(),
    // 送られてこなかった数は、前の値を残す
    ...(post.reply_count != null ? { reply_count: countOrNull(post.reply_count) } : {}),
    ...(post.like_count != null ? { like_count: countOrNull(post.like_count) } : {}),
  }], { merge: true, returning: true });
  const who = (row && row.username) || null;
  if (who && body.status === "vendor") await updateAuthor(who, { is_vendor: true });
  else if (who && wasVendor) await updateAuthor(who, { is_vendor: false });
  return json(200, { item: row || null });
}

export const config = { path: "/api/candidates" };
