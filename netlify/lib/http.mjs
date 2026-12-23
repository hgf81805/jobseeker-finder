// API の応答と、送られてきた値の検査をまとめる（どの関数も同じ形で返すため）

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export async function readJson(req) {
  try { return await req.json(); } catch (e) { return {}; }
}

export const unauthorized = () => json(401, { error: "unauthorized", message: "ログインしてください。" });
export const forbidden = () => json(403, { error: "forbidden", message: "このページはメインアカウントだけが開けます。" });
export const methodNotAllowed = () => json(405, { error: "method_not_allowed" });
export const badRequest = message => json(400, { error: "bad_request", message });
export const noDb = (message = "データベースが設定されていません。") => json(503, { error: "no_db", message });
export const dbError = message => json(502, { error: "db_error", message });

// 値の検査
const CODE_RE = /^[A-Za-z0-9_-]{5,20}$/;         // Threads の投稿コード
const USERNAME_RE = /^[A-Za-z0-9._]{1,40}$/;     // Threads のユーザー名
const THREADS_URL_RE = /^https:\/\/(www\.)?threads\.(com|net)\//;
export const isCode = v => CODE_RE.test(String(v ?? ""));
export const isUsername = v => USERNAME_RE.test(String(v ?? ""));
export const isThreadsUrl = v => THREADS_URL_RE.test(String(v ?? ""));
export const asArray = v => (Array.isArray(v) ? v : []);

// 数字にして丸める（数字でなければ 0）
export const toInt = v => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
// 整数にして範囲に収める（数字でなければ既定値）
export function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
}
// 正の整数の id（それ以外は null）
export function positiveId(v) {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}
// コメント数・いいね数：0 以上の整数（無い・数字でなければ null）
export const countOrNull = v => (v != null && Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : null);
// 投稿日時（秒）を ISO の文字列に（無い・数字でなければ null）
export function epochToIso(v) {
  const n = parseInt(v, 10);
  return v && !Number.isNaN(n) ? new Date(n * 1000).toISOString() : null;
}
export const captionOrNull = v => (v ? String(v).slice(0, 2000) : null);
// 前後の空白を取り、空のものを除いたキーワード（30個まで）
export const cleanKeywords = v => asArray(v).map(k => String(k).trim()).filter(Boolean).slice(0, 30);
// 名前の入力：連続する空白を1つにして、前後を取り、長さを切る
export const cleanName = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
