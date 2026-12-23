import { requireUser, ownerFilter } from "../lib/guard.mjs";
import { json, readJson, methodNotAllowed, asArray, isCode, isUsername } from "../lib/http.mjs";
import { dbEnabled, rest, inList } from "../lib/db.mjs";

const NONE = { enabled: false, codes: {}, skipped: {}, vendors: [] };

// 登録済みの投稿・前に外した投稿（業者・削除済み）・業者と分かっている投稿者を返す（存在確認の前に外してクレジットを節約する）
export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { owner, res } = await requireUser(req, context);
  if (res) return res;
  if (!dbEnabled()) return json(200, NONE);
  const body = await readJson(req);
  const codes = asArray(body.codes).map(String).filter(isCode).slice(0, 100);
  const usernames = asArray(body.usernames).map(String).filter(isUsername).slice(0, 100);
  const mine = ownerFilter(owner);
  const inCodes = `in.${encodeURIComponent(inList(codes))}`;
  try {
    const known = codes.length ? await rest(`candidates?select=code,status&${mine}&code=${inCodes}`) : [];
    const skipped = codes.length ? await rest(`skipped_posts?select=code,reason&${mine}&code=${inCodes}`) : [];
    const vendors = usernames.length ? await rest(`authors?select=username&${mine}&is_vendor=eq.true&username=in.${encodeURIComponent(inList(usernames))}`) : [];
    return json(200, {
      enabled: true,
      codes: Object.fromEntries(asArray(known).map(r => [r.code, r.status])),
      skipped: Object.fromEntries(asArray(skipped).map(r => [r.code, r.reason])),
      vendors: asArray(vendors).map(r => r.username),
    });
  } catch (e) {
    return json(200, NONE);
  }
};

export const config = { path: "/api/known" };
