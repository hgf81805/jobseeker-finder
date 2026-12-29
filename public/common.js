// 全ページ（トップ・/up・/credits・/access）で使う小物
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// API を呼び、成否・状態コード・中身を返す（失敗しても例外にしない。通信できないときだけ例外）
async function request(path, body, method) {
  const r = await fetch(path, { method: method || (body ? "POST" : "GET"), headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  let data = {};
  try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}

// 管理ページの最初の読み込み。ログインしていない・失敗したときは案内を出して null を返す
function showLoadError({ ok, status, data }) {
  if (status === 401) { $("needLogin").hidden = false; return null; }
  if (!ok) { $("err").textContent = data.message || "読み込めませんでした。"; $("err").hidden = false; return null; }
  return data;
}
