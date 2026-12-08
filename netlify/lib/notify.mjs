import { ACCOUNTS } from "./auth.mjs";
import { dbEnabled, rest, creditsUsedToday, dailyLimit } from "./db.mjs";
import { clientIp } from "./access.mjs";

// 検索のたびに LINE へ通知する（LINE公式アカウントの Messaging API の push）
// 環境変数：LINE_CHANNEL_TOKEN（チャネルアクセストークン・長期）、LINE_NOTIFY_TO（送り先のユーザーID。複数はカンマ区切り）
// どちらかが無ければ何もしない。通知に失敗しても検索の保存は止めない
const token = () => (process.env.LINE_CHANNEL_TOKEN || "").trim();
const targets = () => (process.env.LINE_NOTIFY_TO || "").split(",").map(s => s.trim()).filter(s => /^U[0-9a-f]{32}$/.test(s));
export const lineEnabled = () => !!(token() && targets().length);

const fmtJst = d => new Date(d).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export async function buildSearchMessage({ req, context, owner, search }) {
  const ip = clientIp(req, context);
  let ipName = null, used = null, limit = null;
  if (dbEnabled()) {
    try {
      const [n] = ip ? await rest(`ip_names?select=name&ip=eq.${encodeURIComponent(ip)}`) : [];
      ipName = n ? n.name : null;
    } catch (e) {}
    try { used = await creditsUsedToday(); } catch (e) {}
    try { limit = await dailyLimit(); } catch (e) {}
  }
  const kw = (search.keywords || []).join(" / ").slice(0, 200);
  return [
    `🔍 ${ACCOUNTS[owner] ? ACCOUNTS[owner].name : owner}が検索しました（${fmtJst(Date.now())}）`,
    `キーワード：${kw || "—"}`,
    `条件：直近${search.days}日・コメント${search.maxReplies}件以下`,
    `表示 ${search.shown}件／除外 ${search.excluded}件／使用 ${search.credits}クレジット`,
    used != null && limit != null ? `今日の合計：${used.toLocaleString()} ／ ${limit.toLocaleString()} クレジット` : null,
    `IP：${ip || "不明"}${ipName ? `（${ipName}）` : "（未登録）"}`,
  ].filter(Boolean).join("\n");
}

export async function sendLine(text) {
  if (!lineEnabled()) return false;
  let ok = true;
  for (const to of targets()) {
    try {
      const r = await fetch("https://api.line.me/v2/bot/message/push", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ to, messages: [{ type: "text", text: text.slice(0, 4900) }] }),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) { ok = false; console.error("line push failed", r.status, (await r.text()).slice(0, 200)); }
    } catch (e) { ok = false; console.error("line push error", e.message); }
  }
  return ok;
}
