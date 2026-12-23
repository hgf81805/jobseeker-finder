import { logAccess } from "../lib/access.mjs";
import { requireUser, ownerFilter } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, badRequest, noDb, dbError, isCode, positiveId, cleanName } from "../lib/http.mjs";
import { dbEnabled, rest, upsert, deleteRows } from "../lib/db.mjs";

const COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
const labelName = v => cleanName(v, 30);
const duplicate = () => json(409, { error: "duplicate", message: "同じ名前のラベルがあります。" });
const withoutOwner = row => { if (row) delete row.owner; return row; };

// GET：ラベルの一覧（付いている候補の数つき）
// POST {name, color}：作る ／ PATCH {id, name?, color?}：名前・色を変える ／ DELETE ?id=：消す（付けた印も外れる）
// POST {action:"assign", code, label_id, on}：候補にラベルを付ける・外す
export default async (req, context) => {
  const { owner, res } = await requireUser(req, context, "labels");
  if (res) return res;
  if (!dbEnabled()) return noDb();
  const mine = ownerFilter(owner); // ログイン中のアカウントのラベルだけを読み書きする
  const nameTaken = async (name, exceptId) =>
    (await rest(`labels?select=id&${mine}&name=eq.${encodeURIComponent(name)}${exceptId ? `&id=neq.${exceptId}` : ""}`) || []).length > 0;
  try {
    if (req.method === "GET") {
      const [labels, links] = await Promise.all([
        rest(`labels?select=id,name,color,created_at&${mine}&order=created_at.asc`),
        rest(`candidate_labels?select=label_id&${mine}&limit=100000`),
      ]);
      const counts = {};
      for (const l of links || []) counts[l.label_id] = (counts[l.label_id] || 0) + 1;
      return json(200, { labels: (labels || []).map(l => ({ ...l, count: counts[l.id] || 0 })), colors: COLORS });
    }
    await logAccess(req, context, "labels");
    if (req.method === "POST") {
      const body = await readJson(req);
      if (body.action === "assign") {
        const id = positiveId(body.label_id);
        if (!id || !isCode(body.code)) return badRequest("ラベルか投稿の指定が正しくありません。");
        if (body.on) await upsert("candidate_labels", "owner,code,label_id", [{ owner, code: body.code, label_id: id }]);
        else await deleteRows(`candidate_labels?${mine}&code=eq.${body.code}&label_id=eq.${id}`);
        return json(200, { ok: true });
      }
      const name = labelName(body.name);
      if (!name) return badRequest("ラベルの名前を入れてください。");
      const color = COLORS.includes(body.color) ? body.color : "gray";
      if (await nameTaken(name)) return duplicate();
      const [row] = await rest("labels", { method: "POST", prefer: "return=representation", body: [{ owner, name, color }] });
      return json(200, { label: { ...withoutOwner(row), count: 0 } });
    }
    if (req.method === "PATCH") {
      const body = await readJson(req);
      const id = positiveId(body.id);
      if (!id) return badRequest("ラベルの指定が正しくありません。");
      const patch = {};
      if (body.name !== undefined) {
        patch.name = labelName(body.name);
        if (!patch.name) return badRequest("ラベルの名前を入れてください。");
        if (await nameTaken(patch.name, id)) return duplicate();
      }
      if (body.color !== undefined) {
        if (!COLORS.includes(body.color)) return badRequest("色の指定が正しくありません。");
        patch.color = body.color;
      }
      const [row] = await rest(`labels?${mine}&id=eq.${id}`, { method: "PATCH", prefer: "return=representation", body: patch });
      return json(200, { label: withoutOwner(row) || null });
    }
    if (req.method === "DELETE") {
      const id = positiveId(new URL(req.url).searchParams.get("id"));
      if (!id) return badRequest("ラベルの指定が正しくありません。");
      await deleteRows(`labels?${mine}&id=eq.${id}`);
      return json(200, { ok: true });
    }
    return methodNotAllowed();
  } catch (e) {
    return dbError(`ラベルを保存できませんでした。詳細：${e.detail || e.message}`);
  }
};

export const config = { path: "/api/labels" };
