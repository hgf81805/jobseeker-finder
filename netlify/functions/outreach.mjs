import { isLoggedIn, unauthorized, json } from "../lib/auth.mjs";
import { dbEnabled, rest } from "../lib/db.mjs";

// 声かけ数（転職の Threads アカウントが、他人の投稿やコメントへ自分から声をかけた数）。
// 集計は threads-bot の夜間処理（scripts/hrnp/outreach_log.py）が毎晩 app_settings の outreach_summary に書く。
//   GET  … 集計を読む
//   POST … 1件を「初回の声かけから外す」（kind: "対象外"）／「初回に戻す」（kind: "初回"、自動の判定が初回なら ""）。
//          集計をその場で数え直して画面にすぐ反映し、outreach_overrides にも残す。
//          threads-bot の夜間処理がそれをシートの「種類（手で直す）」列に取り込み、以後はシートが正本になる。
const KINDS = ["", "対象外", "初回"];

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
    if (c.firsts) days.add(String(it.at).slice(0, 10));
  }
  return { ...out, days: days.size };
}

async function loadSummary() {
  const rows = await rest("app_settings?select=value,updated_at&key=eq.outreach_summary");
  return rows && rows[0] ? rows[0].value : null;
}

async function save(key, value) {
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: [{ key, value, updated_at: new Date().toISOString() }],
  });
}

export default async (req) => {
  if (!isLoggedIn(req)) return unauthorized();
  if (!dbEnabled()) return json(503, { error: "no_db", message: "データベースが設定されていません。" });
  try {
    if (req.method === "POST") {
      let body;
      try { body = await req.json(); } catch (e) { return json(400, { error: "bad_request", message: "送られた内容を読めませんでした。" }); }
      const link = String(body.link || "");
      const kind = String(body.kind ?? "");
      if (!KINDS.includes(kind)) return json(400, { error: "bad_kind", message: "種類が正しくありません。" });
      const sum = await loadSummary();
      if (!sum) return json(404, { error: "no_data", message: "まだ集計がありません。" });
      let hit = null, week = null;
      for (const w of sum.weeks || []) {
        const it = (w.items || []).find(x => x.link && x.link === link);
        if (it) { hit = it; week = w; break; }
      }
      if (!hit) return json(404, { error: "not_found", message: "その声かけが見つかりません（直近8週のものだけ直せます）。" });
      const before = hit.kind;
      hit.manual = kind;
      hit.kind = kind || hit.auto || "初回";
      if (before !== hit.kind) {
        // 週と日ごとは中身から数え直す。月は中身を持たないので差分で直す（日数は fdays から数え直す）
        Object.assign(week, aggItems(week.items));
        for (const d of week.daily || []) {
          if (d.future) continue;
          Object.assign(d, aggItems(week.items.filter(x => String(x.at).slice(0, 10) === d.date)));
        }
        const m = (sum.months || []).find(x => x.ym === String(hit.at).slice(0, 7));
        if (m) {
          const a = contrib(hit, before), b = contrib(hit, hit.kind);
          for (const k in a) m[k] = Math.max(0, (m[k] || 0) - a[k] + b[k]);
          const day = String(hit.at).slice(0, 10);
          m.fdays = m.fdays || {};
          m.fdays[day] = Math.max(0, (m.fdays[day] || 0) - a.firsts + b.firsts);
          m.days = Object.values(m.fdays).filter(n => n > 0).length;
        }
        await save("outreach_summary", sum);
      }
      const ovRows = await rest("app_settings?select=value&key=eq.outreach_overrides");
      const ov = (ovRows && ovRows[0] && ovRows[0].value) || {};
      ov[link] = kind;
      await save("outreach_overrides", ov);
      return json(200, sum);
    }
    const sum = await loadSummary();
    if (!sum) return json(404, { error: "no_data", message: "まだ集計がありません（threads-bot の夜間処理が初めて動くと表示されます）。" });
    return json(200, sum);
  } catch (e) {
    return json(502, { error: "db_error", message: "声かけ数を読み書きできませんでした。" });
  }
};

export const config = { path: "/api/outreach" };
