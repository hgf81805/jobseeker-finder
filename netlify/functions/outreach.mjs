import { requireUser } from "../lib/guard.mjs";
import { json, noDb, dbError } from "../lib/http.mjs";
import { dbEnabled, getSetting, setSetting } from "../lib/db.mjs";

// 声かけ数（転職の Threads アカウントが、他人の投稿やコメントへ自分から声をかけた数）。
// 集計は threads-bot の夜間処理（scripts/hrnp/outreach_log.py）が毎晩 app_settings の outreach_summary に書く。
//   GET  … 集計を読む
//   POST … 1件を「初回の声かけから外す」（kind: "対象外"）／「初回に戻す」（kind: "初回"、自動の判定が初回なら ""）。
//          集計をその場で数え直して画面にすぐ反映し、outreach_overrides にも残す。
//          threads-bot の夜間処理がそれをシートの「種類（手で直す）」列に取り込み、以後はシートが正本になる。
const KINDS = ["", "対象外", "初回"];
const dayOf = it => String(it.at).slice(0, 10);

// 1件の声かけが、種類 kind のときに各数へ足す分
function contrib(it, kind) {
  const f = kind === "初回";
  return {
    firsts: f ? 1 : 0,
    conversed: f && it.conversed ? 1 : 0,
    comment: f && it.place === "comment" ? 1 : 0,
    continued: kind === "続き" ? 1 : 0,
    excluded: kind === "対象外" ? 1 : 0,
  };
}

function aggItems(items) {
  const out = { firsts: 0, conversed: 0, comment: 0, continued: 0, excluded: 0 };
  const days = new Set();
  for (const it of items) {
    const c = contrib(it, it.kind);
    for (const k in out) out[k] += c[k];
    if (c.firsts) days.add(dayOf(it));
  }
  return { ...out, days: days.size };
}

// 1件の種類が before から変わったので、週・日・月の数を直す
function recount(sum, week, hit, before) {
  // 週と日ごとは中身から数え直す
  Object.assign(week, aggItems(week.items));
  for (const d of week.daily || []) {
    if (d.future) continue;
    Object.assign(d, aggItems(week.items.filter(x => dayOf(x) === d.date)));
  }
  // 月は中身を持たないので差分で直す（日数は fdays から数え直す）
  const m = (sum.months || []).find(x => x.ym === String(hit.at).slice(0, 7));
  if (!m) return;
  const a = contrib(hit, before), b = contrib(hit, hit.kind);
  for (const k in a) m[k] = Math.max(0, (m[k] || 0) - a[k] + b[k]);
  const day = dayOf(hit);
  m.fdays = m.fdays || {};
  m.fdays[day] = Math.max(0, (m.fdays[day] || 0) - a.firsts + b.firsts);
  m.days = Object.values(m.fdays).filter(n => n > 0).length;
}

function findItem(sum, link) {
  for (const week of sum.weeks || []) {
    const hit = (week.items || []).find(x => x.link && x.link === link);
    if (hit) return { hit, week };
  }
  return {};
}

async function setKind(req) {
  let body;
  try { body = await req.json(); } catch (e) { return json(400, { error: "bad_request", message: "送られた内容を読めませんでした。" }); }
  const link = String(body.link || "");
  const kind = String(body.kind ?? "");
  if (!KINDS.includes(kind)) return json(400, { error: "bad_kind", message: "種類が正しくありません。" });
  const sum = await getSetting("outreach_summary");
  if (!sum) return json(404, { error: "no_data", message: "まだ集計がありません。" });
  const { hit, week } = findItem(sum, link);
  if (!hit) return json(404, { error: "not_found", message: "その声かけが見つかりません（直近8週のものだけ直せます）。" });
  const before = hit.kind;
  hit.manual = kind;
  hit.kind = kind || hit.auto || "初回";
  if (before !== hit.kind) {
    recount(sum, week, hit, before);
    await setSetting("outreach_summary", sum);
  }
  const overrides = (await getSetting("outreach_overrides")) || {};
  overrides[link] = kind;
  await setSetting("outreach_overrides", overrides);
  return json(200, sum);
}

export default async (req, context) => {
  const { res } = await requireUser(req, context);
  if (res) return res;
  if (!dbEnabled()) return noDb();
  try {
    if (req.method === "POST") return await setKind(req);
    const sum = await getSetting("outreach_summary");
    if (!sum) return json(404, { error: "no_data", message: "まだ集計がありません（threads-bot の夜間処理が初めて動くと表示されます）。" });
    return json(200, sum);
  } catch (e) {
    return dbError("声かけ数を読み書きできませんでした。");
  }
};

export const config = { path: "/api/outreach" };
