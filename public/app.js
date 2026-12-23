// ===== 設定 =====
// クレジット：検索は1件2（投稿者情報つき）、削除の確認は1件3
// 検索は20件ずつ取り、表示が足りないときだけ次の20件を取る
const PAGE_SIZE = 20;
const MAX_PAGES = 3;
const DEFAULT_VENDOR_WORDS = [
  "募集中", "募集して", "採用中", "採用情報", "求人情報", "求人中", "ご応募", "応募はこちら", "応募から",
  "一緒に働きませんか", "働きませんか", "お祝い金", "未経験歓迎", "大歓迎",
  "弊社", "当社", "株式会社", "公式LINE", "LINE登録", "DMください", "DMで", "プロフから", "プロフのリンク",
  "無料相談", "キャリア相談", "転職支援", "ご紹介します", "お伝えします", "コメントしてもらえたら",
  "人に聞きたい", "ノウハウ", "攻略", "キャリアコンサル", "採用担当", "人材", "転職のリアル", "転職ノート"
];
const NAME_MARKERS = ["転職", "キャリア", "採用", "求人", "人材", "株式会社", "公式", "支援", "コンサル", "ノウハウ", "|", "｜"];
// 編集できる言葉とは別に、必ず業者として扱うもの
const ALWAYS_VENDOR = [/note\.com/i];
const STATUS_LABEL = { new: "候補", contacted: "声かけ済", replied: "返信あり", meeting: "面談", won: "成約", skip: "対象外", vendor: "業者" };
// 支援の対象：雇用形態は正社員・派遣・業務委託（地域は全国、年代・職種は問わない）
const SUPPORTED_WORK = ["正社員", "派遣", "業務委託"];
const LABEL_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
const COLOR_NAME = { gray: "グレー", red: "赤", orange: "オレンジ", yellow: "黄", green: "緑", teal: "青緑", blue: "青", purple: "紫", pink: "ピンク" };
const VIEWS = { search: "viewSearch", list: "viewList", kw: "viewKw", labels: "viewLabels", outreach: "viewOutreach" };

// ===== 画面の状態 =====
let hasDb = false;
let running = false;          // 検索中は二重に押せないようにする
let lastExcluded = [];        // 直近の検索で除外した投稿（除外リストのボタンから参照）
let listStatus = "not_vendor"; // 候補一覧の最初の絞り込みは「業者以外」
let listLabel = "";
let listPage = 1;
let labels = [];
let labelsLoaded = false;
let newLabelColor = "blue";
const insightCache = {};
// 声かけ数：週ごとの一覧で選んでいる週と「続きも表示」の状態（外す／戻すの後に描き直しても保つ）
const orState = { week: 0, showCont: false, data: null, pending: new Set() };

// ===== 共通の小物 =====
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = ts => new Date(ts * 1000).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtIso = s => fmtTime(Date.parse(s) / 1000);
const isoToEpoch = s => (s ? Date.parse(s) / 1000 : 0);
const isThreadsUrl = u => /^https:\/\/(www\.)?threads\.(com|net)\//.test(u || "");

// Threads の投稿URL。投稿者が分かれば /@ユーザー名/post/コード、分からなければ短縮形の /t/コード にする
function threadsUrl(post, user) {
  const code = encodeURIComponent(post.code || "");
  if (user && user.username) return `https://www.threads.com/@${encodeURIComponent(user.username)}/post/${code}`;
  if (post.url && /\/@[^/]+\/post\//.test(post.url)) return post.url;
  return `https://www.threads.com/t/${code}`;
}

class ApiError extends Error { constructor(status, body) { super(body.message || "エラー"); this.status = status; this.code = body.error; } }
async function api(path, body, method) {
  const r = await fetch(path, { method: method || (body ? "POST" : "GET"), headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}

// 各タブのお知らせ欄（status info／warn／bad／ok）
function showMsg(el, kind, text) { el.className = "status " + kind; el.textContent = text; el.hidden = !text; }
// データベースが無いときは案内を出して false を返す。あれば「読み込み中…」を出す
function dbReady(el, what) {
  if (!hasDb) { showMsg(el, "warn", `データベースが設定されていないため、${what}`); return false; }
  showMsg(el, "info", "読み込み中…");
  return true;
}
function alertInline(el, text) {
  const s = document.createElement("span");
  s.className = "saved"; s.style.color = "var(--bad)"; s.textContent = text;
  el.appendChild(s); setTimeout(() => s.remove(), 3000);
}
// 押されているボタンの表示をそろえる
const setPressed = (box, value) => box.querySelectorAll(".act").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.set === value)));
// 「対象外」「業者」ボタン（押されているかどうかは pressed の値）
const markButtons = (pressed = {}) =>
  `<button type="button" class="act" data-set="skip" aria-pressed="${!!pressed.skip}">対象外</button>
        <button type="button" class="act" data-set="vendor" aria-pressed="${!!pressed.vendor}">業者</button>`;
const metricsHtml = post => `<span>コメント <strong>${post.reply_count ?? 0}</strong></span>
            <span>いいね <strong>${post.like_count ?? 0}</strong></span>`;
// 投稿をサーバーに送る形（候補として保存するとき）
const postPayload = (post, user, url) => ({
  code: post.code, url, caption: post.caption, posted_at: post.post_timestamp,
  reply_count: post.reply_count, like_count: post.like_count,
  username: user && user.username, full_name: user && user.full_name
});

// ===== ログイン =====
function showApp(on) { $("login").hidden = on; $("app").hidden = !on; if (!on) $("loginEmail").focus(); }
async function checkSession() {
  try {
    const me = await api("/api/me");
    showApp(me.loggedIn);
    $("acctName").textContent = me.account ? `ログイン中：${me.account}` : "";
    $("keyWarn").hidden = me.hasKey;
    hasDb = !!me.hasDb;
  } catch (e) { showApp(false); }
}
$("loginForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  $("loginBtn").disabled = true;
  $("loginErr").textContent = "";
  try {
    await api("/api/login", { email: $("loginEmail").value, password: $("loginPass").value, keep: $("loginKeep").checked });
    $("loginPass").value = "";
    await checkSession();
    refreshUsage();
  } catch (e) {
    $("loginErr").textContent = e.status === 401 ? "メールアドレスかパスワードが違います。" : "ログインできませんでした。時間をおいてもう一度お試しください。";
    $("loginPass").value = "";
  } finally { $("loginBtn").disabled = false; }
});
// ログアウトしたら画面を読み直し、前のアカウントの検索結果や一覧を残さない
$("logout").addEventListener("click", async () => { try { await api("/api/logout", {}); } catch (e) {} location.reload(); });

// 今日（日本時間）使ったクレジット ／ 1日の上限
async function refreshUsage() {
  try {
    const u = await api("/api/usage");
    $("usage").textContent = u.used == null ? "—" : `${u.used.toLocaleString()} ／ ${u.limit.toLocaleString()} クレジット`;
  } catch (e) { $("usage").textContent = "—"; }
}

// ===== タブの切り替え =====
const LOADERS = { list: () => loadList(), labels: () => loadLabels(), kw: () => loadKeywords(), outreach: () => loadOutreach() };
document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => {
  const view = t.dataset.view;
  document.querySelectorAll(".tab").forEach(x => x.setAttribute("aria-pressed", String(x === t)));
  for (const [name, id] of Object.entries(VIEWS)) $(id).hidden = view !== name;
  if (LOADERS[view]) LOADERS[view]();
}));
const openTab = view => document.querySelector(`.tab[data-view="${view}"]`).click();

// ===== 検索フォーム =====
$("vendorWords").value = DEFAULT_VENDOR_WORDS.join(" ");
try { const saved = localStorage.getItem("jf-vendor-words"); if (saved) $("vendorWords").value = saved; } catch (e) {}
$("vendorWords").addEventListener("change", () => { try { localStorage.setItem("jf-vendor-words", $("vendorWords").value); } catch (e) {} });

document.querySelectorAll(".preset").forEach(b => b.addEventListener("click", () => {
  const words = parseKeywords($("q").value);
  if (!words.includes(b.textContent)) words.push(b.textContent);
  $("q").value = words.join(" ");
}));

function parseKeywords(text) {
  return [...new Set(String(text).split(/[\s,、，]+/).map(s => s.trim()).filter(Boolean))].slice(0, 30);
}
function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
// 入力欄の数字を範囲に収め、収めた値を欄にも書き戻す
function readNumber(id, min, max, fallback) {
  const n = clampInt($(id).value, min, max, fallback);
  $(id).value = n;
  return n;
}
function readForm() {
  const days = readNumber("days", 1, 7, 5);
  const maxReplies = readNumber("maxReplies", 0, 999, 0);
  const want = readNumber("want", 1, 10, 10);
  return {
    keywords: parseKeywords($("q").value), days, maxReplies, want,
    noVendor: $("noVendor").checked, onlyNew: $("onlyNew").checked,
    vendorWords: parseKeywords($("vendorWords").value)
  };
}
function updateEstimate() {
  $("estimate").textContent = (PAGE_SIZE * MAX_PAGES * 2).toLocaleString();
}
["days", "maxReplies", "want"].forEach(id => $(id).addEventListener("change", updateEstimate));
updateEstimate();

// 業者の判定。本文での判定は検索直後に、表示名での判定は投稿者が分かってから行う
function captionVendorReason(post, words) {
  const caption = post.caption || "";
  if (ALWAYS_VENDOR.some(re => re.test(caption))) return "本文に「note.com」";
  const hit = words.find(w => caption.includes(w));
  if (hit) return `本文に「${hit}」`;
  if (/[①②③④⑤⑥]/.test(caption) && /(聞きたい|どれ|教えて)/.test(caption)) return "アンケート型の集客投稿";
  return null;
}
function nameVendorReason(user) {
  if (!user) return null;
  const name = (user.full_name || "") + " " + (user.username || "");
  const hit = NAME_MARKERS.find(w => name.includes(w));
  return hit ? `表示名に「${hit}」（発信・業者アカウント）` : null;
}

function showStatus(kind, html) { const el = $("status"); el.className = "status " + kind; el.innerHTML = html; el.hidden = false; }
function hideStatus() { $("status").hidden = true; }

$("form").addEventListener("submit", async ev => {
  ev.preventDefault();
  if (running) return;
  const f = readForm();
  if (!f.keywords.length) { showStatus("bad", "キーワードを1つ以上入れてください。"); $("q").focus(); return; }
  running = true; $("go").disabled = true;
  try { await runSearch(f); } finally { running = false; $("go").disabled = false; }
});

// ===== 検索の実行 =====
// 20件ずつ投稿者情報つき（1件2）で取り、無料の判定だけで表示件数をそろえる
async function runSearch(f) {
  showStatus("info", '<span class="progress" id="prog">検索しています…</span>');
  const prog = msg => { const el = $("prog"); if (el) el.textContent = msg; };
  const excluded = [], shown = [], seen = new Set();
  const exclude = (it, tag, label, why) => excluded.push({ it, tag, label, why });
  let alreadySaved = 0; // 候補一覧に取得済み（業者以外）の投稿。結果にも除外リストにも出さない
  let credits = 0, fetched = 0, total = null, since = null;
  const stats = () => ({ credits, fetched, total, since, alreadySaved });
  try {
    if (hasDb && f.onlyNew) {
      const last = await api("/api/last-search", { keywords: f.keywords }).catch(() => ({ at: null }));
      if (last.at) since = Math.floor(Date.parse(last.at) / 1000) - 24 * 3600;
    }
    for (let page = 1; page <= MAX_PAGES && shown.length < f.want; page++) {
      prog(`投稿を検索中… ${page}ページ目`);
      const p = await api("/api/search", { keywords: f.keywords, days: f.days, size: PAGE_SIZE, page, since, details: true });
      const items = p.content || [];
      const meta = p.metadata || {};
      credits += meta.credits_consumed || 0;
      if (total == null) total = meta.total_count ?? null;
      fetched += items.length;

      // 1) コメント数と業者の言葉で外す（クレジットを使わない判定）
      let overReplies = false;
      const passed = [];
      for (const it of items) {
        if (!it || !it.post || seen.has(it.post.code)) continue;
        seen.add(it.post.code);
        const rc = it.post.reply_count || 0;
        if (rc > f.maxReplies) { exclude(it, "replies", "コメント数", `コメント${rc}件`); overReplies = true; continue; }
        const vr = f.noVendor ? (captionVendorReason(it.post, f.vendorWords) || nameVendorReason(it.user)) : null;
        if (vr) { exclude(it, "vendor", "業者", vr); continue; }
        passed.push(it);
      }

      // 2) 登録済み・前に外した投稿・業者と登録済みの投稿者を外す
      const known = await fetchKnown(passed);
      const vendorSet = new Set(known.vendors || []);
      for (const it of passed) {
        const st = known.codes && known.codes[it.post.code];
        const sk = known.skipped && known.skipped[it.post.code];
        const uname = it.user && it.user.username;
        if (st === "vendor") exclude(it, "vendor", "業者", "候補一覧で業者に登録済み");
        else if (st) alreadySaved++;
        else if (sk === "deleted") exclude(it, "deleted", "削除済み", "前回の確認で削除済み");
        else if (f.noVendor && (sk === "vendor" || (uname && vendorSet.has(uname)))) exclude(it, "vendor", "業者", sk === "vendor" ? "前回の確認で業者と判定" : "業者として登録済みの投稿者");
        else if (shown.length < f.want) shown.push({ post: it.post, user: it.user, verified: false });
      }
      if (overReplies || items.length < PAGE_SIZE) break;
    }
    hideStatus();
    render(shown, excluded, stats());
    attachInsights("results", "resultsFilter", "resultsAiStatus", shown.map(({ post, user }) => ({ code: post.code, caption: post.caption, username: user && user.username, full_name: user && user.full_name })));
    saveSearch(f, shown, excluded, [], { credits, fetched });
    refreshUsage();
  } catch (e) {
    if (e.status === 401) { showApp(false); return; }
    showStatus("bad", `<div><b>検索できませんでした。</b>${esc(e.message)}</div>`);
    if (credits) render(shown, excluded, stats());
    refreshUsage();
  }
}

async function fetchKnown(passed) {
  const empty = { codes: {}, skipped: {}, vendors: [] };
  if (!passed.length) return empty;
  const names = [...new Set(passed.map(x => x.user && x.user.username).filter(Boolean))];
  return api("/api/known", { codes: passed.map(x => x.post.code), usernames: names }).catch(() => empty);
}

// ===== 検索結果の表示 =====
function render(shown, excluded, stats) {
  const count = tag => excluded.filter(x => x.tag === tag).length;
  $("summary").innerHTML = [
    ["該当", stats.total != null ? stats.total.toLocaleString() + (stats.total >= 10000 ? "+" : "") : "—"],
    ["確認", stats.fetched], ["表示", shown.length], ["業者を除外", count("vendor")],
    ["削除済みを除外", count("deleted")], ["件数超えを除外", count("replies")],
    ...(stats.alreadySaved ? [["取得済みで非表示", stats.alreadySaved]] : []),
    ["使ったクレジット", stats.credits],
    ...(stats.since ? [["取得した範囲", `${fmtTime(stats.since)} 以降`]] : [])
  ].map(([k, v]) => `<span class="s">${k}<b>${v}</b></span>`).join("");
  $("summary").hidden = false;

  $("results").innerHTML = shown.length ? shown.map(resultCardHtml).join("")
    : stats.since
      ? `<div class="empty">絞り込んだ期間に新しい投稿はありませんでした。指定した期間全体を検索するには、「同じキーワードの前回の検索を基準に取得範囲を絞る」を外してください。</div>`
      : `<div class="empty">条件に合う投稿が見つかりませんでした。期間を延ばすか、コメント数の上限を上げるか、キーワードを足してください。</div>`;

  $("exSummary").textContent = `除外した投稿（${excluded.length}件）`;
  lastExcluded = excluded;
  $("exList").innerHTML = excluded.map(excludedRowHtml).join("");
  $("excluded").hidden = excluded.length === 0;
}

function resultCardHtml({ post, user, verified }) {
  return `
    <article class="card" data-code="${esc(post.code)}" data-username="${esc(user && user.username || "")}" data-time="${post.post_timestamp || 0}">
      <div class="head">
        <span class="who">@${esc(user && user.username)}${user && user.full_name ? `<small>${esc(user.full_name)}</small>` : ""}</span>
        <span class="when">${fmtTime(post.post_timestamp)} 投稿</span>
      </div>
      <p>${esc(post.caption)}</p>
      <div class="foot">
        <span class="metrics">
          ${metricsHtml(post)}
          ${post.impression_count != null ? `<span>閲覧 <strong>${post.impression_count}</strong></span>` : ""}
        </span>
        <span>${verified ? `<span class="pill">表示確認済</span> ` : ""}${user && user.username ? `<button type="button" class="check-profile">プロフィール（1クレジット）</button>` : ""}<a href="${esc(threadsUrl(post, user))}" target="_blank" rel="noopener">Threadsで開く</a></span>
      </div>
      ${hasDb ? `<div class="actions" data-code="${esc(post.code)}">
        ${markButtons()}
      </div>` : ""}
    </article>`;
}

// 除外した投稿は1行に縮めて表示し、押すと本文の全文と Threads へのリンクを開く
function excludedRowHtml(x, idx) {
  const { post, user } = x.it;
  const url = threadsUrl(post, user);
  return `
    <details class="ex-row">
      <summary><span class="ex-tag ${x.tag}">${esc(x.label)}</span>
        <span class="t"><b>${user ? "@" + esc(user.username) : "—"}</b>${esc(x.why)} ・ ${esc((post.caption || "").replace(/\s+/g, " ").slice(0, 60))}</span>
        <a class="ex-open" href="${esc(url)}" target="_blank" rel="noopener">Threads</a>
        ${hasDb ? `<span class="actions ex-actions" data-ex="${idx}">
          ${markButtons()}
        </span>` : ""}</summary>
      <div class="ex-detail">
        <p>${esc(post.caption)}</p>
        <div class="ex-foot">
          <span class="metrics">
            ${metricsHtml(post)}
            ${post.post_timestamp ? `<span>${fmtTime(post.post_timestamp)} 投稿</span>` : ""}
          </span>
          <a href="${esc(url)}" target="_blank" rel="noopener">Threadsで開く</a>
        </div>
      </div>
    </details>`;
}

// 検索1回分の履歴と、表示した投稿を候補として保存する
function saveSearch(f, shown, excluded, skipList, stats) {
  if (!hasDb) return;
  api("/api/record", {
    search: { keywords: f.keywords, days: f.days, maxReplies: f.maxReplies, fetched: stats.fetched, shown: shown.length, excluded: excluded.length, credits: stats.credits },
    items: shown.map(({ post, user }) => postPayload(post, user, post.url)),
    skipped: skipList
  }).catch(() => {});
}

// 「対象外」「業者」「声かけ済」ボタン（検索結果と候補一覧で共通）。押されているボタンをもう一度押すと取り消す
async function onMarkClick(ev) {
  const btn = ev.target.closest(".act");
  if (!btn) return;
  const box = btn.closest(".actions");
  const next = btn.getAttribute("aria-pressed") === "true" ? "new" : btn.dataset.set;
  btn.disabled = true;
  try {
    await api("/api/candidates", { code: box.dataset.code, status: next }, "PATCH");
    setPressed(box, next);
    btn.closest(".card").classList.toggle("done", next === "skip" || next === "vendor");
  } catch (e) {
    alertInline(box, "保存できませんでした");
  } finally { btn.disabled = false; }
}
$("results").addEventListener("click", onMarkClick);
$("list").addEventListener("click", onMarkClick);

// 除外した投稿の「対象外」「業者」ボタン。押すと候補一覧に印付きで登録し、もう一度押すと登録を取り消す
$("exList").addEventListener("click", async ev => {
  const btn = ev.target.closest(".act");
  if (!btn) return;
  ev.preventDefault(); // 行の開け閉めはしない
  const box = btn.closest(".actions");
  const x = lastExcluded[Number(box.dataset.ex)];
  if (!x) return;
  const { post, user } = x.it;
  const next = btn.getAttribute("aria-pressed") === "true" ? "none" : btn.dataset.set;
  btn.disabled = true;
  try {
    await api("/api/candidates", { status: next, post: postPayload(post, user, threadsUrl(post, user)) });
    setPressed(box, next);
  } catch (e) {
    alertInline(box, "保存できませんでした");
  } finally { btn.disabled = false; }
});

// ===== AIの読み取り =====
// 各カードに「段階・職種・地域・悩み・要約」を付け、絞り込みの帯を用意する
async function attachInsights(containerId, filterId, statusId, posts) {
  const box = $(containerId), bar = $(filterId), st = $(statusId);
  bar.hidden = true; st.hidden = true;
  if (!posts.length) return;
  box.querySelectorAll(".card[data-code]").forEach(card => {
    if (card.querySelector(".insight")) return;
    const div = document.createElement("div");
    div.className = "insight loading";
    div.textContent = "AIが読み取り中…";
    (card.querySelector(".profile") || card.querySelector("p")).before(div); // 本文の上に置く
  });
  const res = await fetchInsights(posts.filter(p => !insightCache[p.code]));
  box.querySelectorAll(".card[data-code]").forEach(card => {
    const ins = insightCache[card.dataset.code];
    const div = card.querySelector(".insight");
    if (!div) return;
    if (!ins) { div.remove(); return; }
    card.dataset.stage = ins.stage; card.dataset.job = ins.job; card.dataset.seeker = String(ins.is_seeker);
    card.dataset.worries = (ins.worries || []).join("|");
    card.dataset.distress = ins.distress || "none";
    card.dataset.score = String(leadScore(ins));
    card.classList.toggle("has-distress", card.dataset.distress !== "none");
    div.className = "insight";
    div.innerHTML = insightHtml(ins);
  });
  if (res.message) showMsg(st, res.enabled === false ? "info" : "warn", res.message);
  const got = posts.map(p => insightCache[p.code]).filter(Boolean);
  if (!got.length) return;
  // 絞り込みの選択肢を、読み取れた内容から作る
  const fill = (sel, values, label) => {
    const cur = sel.value;
    sel.innerHTML = `<option value="">${label}：すべて</option>` + values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    if (values.includes(cur)) sel.value = cur;
  };
  const uniq = arr => [...new Set(arr)].filter(v => v && v !== "不明").sort();
  fill(bar.querySelector(".f-stage"), ["考え中", "活動中", "内定・退職決定"].filter(v => got.some(g => g.stage === v)), "段階");
  fill(bar.querySelector(".f-job"), uniq(got.map(g => g.job)), "職種");
  fill(bar.querySelector(".f-worry"), uniq(got.flatMap(g => g.worries || [])), "悩み");
  bar.hidden = false;
  if (!bar.dataset.bound) {
    bar.dataset.bound = "1";
    bar.addEventListener("change", () => applyInsightFilter(containerId, filterId));
  }
  applyInsightFilter(containerId, filterId);
}

// まだ読み取り結果を持っていない投稿だけ取りに行き、insightCache に入れる
// サーバーは一度に30件までなので、25件ずつに分けて取る（候補一覧は1ページ50件）
async function fetchInsights(need) {
  const res = { insights: {} };
  for (let i = 0; i < need.length; i += 25) {
    try {
      const part = await api("/api/analyze", { posts: need.slice(i, i + 25) });
      Object.assign(res.insights, part.insights || {});
      if (part.message) { res.message = part.message; res.enabled = part.enabled; }
    } catch (e) { res.message = "AIの読み取りに失敗しました。"; }
  }
  Object.assign(insightCache, res.insights);
  return res;
}

function insightHtml(ins) {
  const chip = (cls, text) => `<span class="ins-chip${cls ? " " + cls : ""}">${text}</span>`;
  const known = v => v && v !== "不明";
  const supported = SUPPORTED_WORK.includes(ins.work_style);
  return `
      ${distressNote(ins.distress)}
      <div class="ins-chips">
        ${ins.distress && ins.distress !== "none" ? chip("distress", ins.distress === "urgent" ? "命に関わるサイン" : "心の不調のサイン") : ""}
        ${ins.is_seeker ? "" : chip("not-seeker", "本人の投稿ではない可能性（業者・発信など）")}
        ${ins.stage !== "不明" ? chip(`stage-${esc(ins.stage)}`, esc(ins.stage)) : ""}
        ${ins.job !== "不明" ? chip("", esc(ins.job)) : ""}
        ${ins.area !== "不明" ? chip("", esc(ins.area)) : ""}
        ${ins.openness === "open" ? chip("open", "反応を求めている") : ""}
        ${ins.openness === "closed" ? chip("closed", "声かけを嫌がっている") : ""}
        ${known(ins.work_style) ? chip(supported ? "" : "unfit", `${esc(ins.work_style)}希望${supported ? "" : "（支援の対象外）"}`) : ""}
        ${known(ins.age_group) ? chip("", esc(ins.age_group)) : ""}
        ${(ins.worries || []).map(w => chip("worry", esc(w))).join("")}
      </div>
      ${ins.summary ? `<div class="ins-sum">${esc(ins.summary)}</div>` : ""}`;
}

function applyInsightFilter(containerId, filterId) {
  const bar = $(filterId), box = $(containerId);
  const stage = bar.querySelector(".f-stage").value, job = bar.querySelector(".f-job").value, worry = bar.querySelector(".f-worry").value;
  const seekerOnly = bar.querySelector(".f-seeker").checked;
  const hideDistress = bar.querySelector(".f-distress").checked;
  const cards = [...box.querySelectorAll(".card[data-code]")];
  let shownCount = 0;
  for (const card of cards) {
    const d = card.dataset;
    const analyzed = d.stage !== undefined;
    const hide = analyzed && (
      (seekerOnly && d.seeker === "false") ||
      (hideDistress && d.distress && d.distress !== "none") ||
      (stage && d.stage !== stage) ||
      (job && d.job !== job) ||
      (worry && !(d.worries || "").split("|").includes(worry)));
    card.classList.toggle("f-hidden", !!hide);
    if (!hide) shownCount++;
  }
  bar.querySelector(".f-count").textContent = `${shownCount} ／ ${cards.length}件を表示`;
  // 並び順：おすすめ順は点数の高い順（同点は新しい順）、そうでなければ投稿の新しい順
  const byTime = (a, b) => Number(b.dataset.time || 0) - Number(a.dataset.time || 0);
  const byScore = (a, b) => Number(b.dataset.score || 0) - Number(a.dataset.score || 0) || byTime(a, b);
  cards.sort(bar.querySelector(".f-sort").value === "score" ? byScore : byTime);
  cards.forEach(c => box.appendChild(c));
}

// 心の不調のサインがある投稿への接し方の案内（売り込みをしないための注意書き）
function distressNote(level) {
  return level === "urgent" ? `<div class="distress-note"><b>命に関わる表現があります。</b>転職や仕事の話はしないでください。</div>` : "";
}

const isSupported = ins => !ins.work_style || ins.work_style === "不明" || SUPPORTED_WORK.includes(ins.work_style);
// おすすめ順の点数：支援の対象外・声かけを嫌がる・本人でない・心の不調は下げ、反応を求めている・動き出している人を上げる
function leadScore(ins) {
  let s = 0;
  if (!ins.is_seeker) s -= 100;
  if (!isSupported(ins)) s -= 60;
  if (ins.openness === "closed") s -= 40;
  if (ins.distress && ins.distress !== "none") s -= 30;
  if (ins.openness === "open") s += 20;
  if (ins.stage === "活動中" || ins.stage === "内定・退職決定") s += 15;
  else if (ins.stage === "考え中") s += 5;
  if (SUPPORTED_WORK.includes(ins.work_style)) s += 10;
  return s;
}

// ===== プロフィール =====
// 自己紹介・リンク・フォロワー数。Instagram のリンクは目立たせる
function profileHtml(p) {
  const urls = new Set();
  const collect = v => {
    if (!v) return;
    if (typeof v === "string") { (v.match(/https?:\/\/[^\s"'<>]+/g) || []).forEach(u => urls.add(u)); return; }
    if (Array.isArray(v)) { v.forEach(collect); return; }
    if (typeof v === "object") Object.values(v).forEach(collect);
  };
  collect(p.bio_links);
  collect(p.biography);
  const igHandle = (String(p.biography || "").match(/(?:instagram|インスタ|insta|IG)\s*[:：]?\s*@([A-Za-z0-9._]{2,30})/i) || [])[1];
  if (igHandle) urls.add(`https://www.instagram.com/${igHandle}/`);
  const links = [...urls].map(u => {
    const ig = /instagram\.com/i.test(u);
    return `<a href="${esc(u)}" target="_blank" rel="noopener" class="${ig ? "ig" : ""}">${ig ? "Instagram：" : ""}${esc(u.replace(/^https?:\/\//, "").slice(0, 60))}</a>`;
  }).join("");
  return `<div class="profile">
    <div><b>プロフィール</b>${p.follower_count != null ? `　フォロワー ${Number(p.follower_count).toLocaleString()}` : ""}${urls.size ? "" : "　ほかの連絡先：なし"}</div>
    ${p.biography ? `<div class="bio">${esc(String(p.biography).slice(0, 240))}</div>` : `<div class="bio">（自己紹介なし）</div>`}
    ${links ? `<div class="links">${links}</div>` : ""}
  </div>`;
}

// 「プロフィール」ボタン：保存済みならクレジットを使わず、無ければ1クレジットで取る
async function onProfileClick(ev) {
  const btn = ev.target.closest(".check-profile");
  if (!btn) return;
  const card = btn.closest(".card");
  btn.disabled = true; btn.textContent = "取得中…";
  try {
    const { profile } = await api("/api/profile", { username: card.dataset.username });
    const old = card.querySelector(".profile");
    if (old) old.remove();
    card.querySelector("p").insertAdjacentHTML("beforebegin", profileHtml(profile));
    btn.remove();
    refreshUsage();
  } catch (e) {
    btn.disabled = false; btn.textContent = "プロフィール（1クレジット）";
    alertInline(btn.parentElement, e.status === 429 ? "今日の上限に達しました" : "取得できませんでした");
  }
}
$("results").addEventListener("click", onProfileClick);
$("list").addEventListener("click", onProfileClick);

// ===== 候補一覧 =====
document.querySelectorAll("#listFilter .chip-btn").forEach(c => c.addEventListener("click", () => {
  setListFilter(c.dataset.status);
  loadList();
}));
// 進み具合の絞り込みを変える（ボタンの押された表示もそろえる）。ページは1に戻す
function setListFilter(status) {
  listStatus = status;
  listPage = 1;
  document.querySelectorAll("#listFilter .chip-btn").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.status === status)));
}

async function loadList() {
  const st = $("listStatus");
  if (!dbReady(st, "候補一覧は使えません。")) { $("list").innerHTML = ""; return; }
  try {
    const q = new URLSearchParams({ page: String(listPage) });
    if (listStatus) q.set("status", listStatus);
    if (listLabel) q.set("label", listLabel);
    const [{ items, total, perPage }] = await Promise.all([api("/api/candidates?" + q), labelsLoaded ? null : loadLabelsData()]);
    renderPager(total || 0, perPage || 50);
    st.hidden = true;
    $("list").innerHTML = items.length ? items.map(candidateCardHtml).join("")
      : `<div class="empty">この条件の候補はまだありません。検索すると、表示した投稿がここに入ります。</div>`;
    attachInsights("list", "listFilter2", "listAiStatus", items.map(c => ({ code: c.code, caption: c.caption, username: c.username, full_name: c.authors && c.authors.full_name })));
  } catch (e) {
    showMsg(st, "bad", e.message || "読み込めませんでした。");
  }
}

function candidateCardHtml(c) {
  const author = c.authors || {};
  const pressed = s => c.status === s;
  return `
      <article class="card${["skip", "vendor"].includes(c.status) ? " done" : ""}" data-code="${esc(c.code)}" data-username="${esc(c.username || "")}" data-time="${isoToEpoch(c.posted_at)}">
        <div class="head">
          <span class="who">@${esc(c.username || "—")}${author.full_name ? `<small>${esc(author.full_name)}</small>` : ""}</span>
          <span class="when">${c.posted_at ? fmtIso(c.posted_at) + " 投稿" : ""}</span>
        </div>
        ${author.profile_checked_at ? profileHtml(author) : ""}
        <p>${esc(c.caption)}</p>
        <div class="card-labels" data-labels="${esc((c.labels || []).join(","))}">${cardLabelsHtml(c.labels || [])}</div>
        <div class="cand-meta">
          <span class="actions" data-code="${esc(c.code)}">
            <button type="button" class="act" data-set="contacted" aria-pressed="${pressed("contacted")}">声かけ済</button>
            ${markButtons({ skip: pressed("skip"), vendor: pressed("vendor") })}
          </span>
          <span class="metrics">取得時　コメント <strong>${c.reply_count ?? "—"}</strong>　いいね <strong>${c.like_count ?? "—"}</strong></span>
          <span>見つけた日 ${fmtIso(c.found_at)}</span>
          ${c.status === "contacted" && c.contacted_at ? `<span>声かけ ${fmtIso(c.contacted_at)}</span>` : ""}
          ${c.username && !author.profile_checked_at ? `<button type="button" class="check-profile">プロフィール（1クレジット）</button>` : ""}
          <a href="${esc(threadsUrl({ code: c.code, url: c.url }, c.username ? { username: c.username } : null))}" target="_blank" rel="noopener">Threadsで開く</a>
          <span class="saved" hidden>保存しました</span>
        </div>
        <textarea class="cand-note" aria-label="メモ" placeholder="メモ（やり取りの内容など）">${esc(c.note || "")}</textarea>
      </article>`;
}

async function saveCandidate(card, patch) {
  const ok = card.querySelector(".saved");
  try {
    await api("/api/candidates", { code: card.dataset.code, ...patch }, "PATCH");
    ok.hidden = false; setTimeout(() => { ok.hidden = true; }, 2000);
  } catch (e) { alertInline(card.querySelector(".cand-meta"), "保存できませんでした"); }
}
$("list").addEventListener("change", ev => {
  const card = ev.target.closest(".card");
  if (!card) return;
  if (ev.target.classList.contains("lbl-toggle")) toggleCardLabel(card, Number(ev.target.value), ev.target.checked, ev.target);
  else if (ev.target.classList.contains("cand-note")) saveCandidate(card, { note: ev.target.value });
});

// ページ送り（50件ずつ）
function renderPager(total, perPage) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (listPage > pages) listPage = pages;
  const from = total ? (listPage - 1) * perPage + 1 : 0, to = Math.min(total, listPage * perPage);
  const html = `<button type="button" data-go="-1" ${listPage <= 1 ? "disabled" : ""}>← 前の50件</button>
    <span>${total.toLocaleString()}件中 ${from}〜${to}件（${listPage} ／ ${pages}ページ）</span>
    <button type="button" data-go="1" ${listPage >= pages ? "disabled" : ""}>次の50件 →</button>`;
  ["pagerTop", "pagerBottom"].forEach(id => { $(id).innerHTML = html; $(id).hidden = total <= perPage; });
}
["pagerTop", "pagerBottom"].forEach(id => $(id).addEventListener("click", ev => {
  const b = ev.target.closest("button[data-go]");
  if (!b || b.disabled) return;
  listPage += Number(b.dataset.go);
  loadList();
  $("viewList").scrollIntoView({ behavior: "smooth", block: "start" });
}));

// ===== キーワードの成績表 =====
async function loadKeywords() {
  const st = $("kwStatus");
  if (!dbReady(st, "成績表は使えません。")) return;
  try {
    const { rows } = await api("/api/keywords");
    st.hidden = true;
    // 1人見つけるのに使ったクレジット（少ない順に並べ、いちばん少ないものに印）
    const per = r => (Number(r.seekers) > 0 ? Number(r.credits) / Number(r.seekers) : null);
    rows.sort((a, b) => (per(a) ?? Infinity) - (per(b) ?? Infinity) || Number(b.searches) - Number(a.searches));
    const vals = rows.map(per).filter(v => v != null);
    const best = vals.length ? Math.min(...vals) : null;
    $("kwBody").innerHTML = rows.length ? rows.map(r => {
      const p = per(r);
      const rate = Number(r.analyzed) > 0 ? Math.round(Number(r.seekers) / Number(r.analyzed) * 100) + "%" : "—";
      const waiting = Number(r.shown) - Number(r.analyzed);
      const cls = p != null && p === best ? "best" : "";
      return `<tr data-kw="${esc(r.keywords)}">
        <td><button type="button" class="keyword-link">${esc(r.keywords)}</button>${waiting > 0 ? `<span class="pending">読み取り待ち${waiting}件</span>` : ""}</td>
        <td class="n">${r.searches}</td><td class="n">${Number(r.credits).toLocaleString()}</td>
        <td class="n">${r.shown}</td><td class="n">${r.seekers}</td><td class="n">${r.active}</td>
        <td class="n">${rate}</td><td class="n ${cls}">${p == null ? "—" : Math.round(p).toLocaleString()}${cls ? '<span class="best-label">最少</span>' : ""}</td>
        <td>${r.last_at ? fmtIso(r.last_at) : ""}</td></tr>`;
    }).join("") : `<tr><td colspan="9">まだ検索の記録がありません。</td></tr>`;
  } catch (e) {
    showMsg(st, "bad", e.message || "読み込めませんでした。");
  }
}
// 行を押すと、そのキーワードで検索画面を開く
$("kwBody").addEventListener("click", ev => {
  const tr = ev.target.closest(".keyword-link")?.closest("tr[data-kw]");
  if (!tr) return;
  $("q").value = tr.dataset.kw.split(" / ").join(" ");
  openTab("search");
  $("q").focus();
});

// ===== ラベル =====
const labelById = id => labels.find(l => l.id === id);
const chipHtml = l => `<span class="label-chip lc-${esc(l.color)}">${esc(l.name)}</span>`;
const labelStatus = (cls, text) => showMsg($("labelStatus"), cls, text);

async function loadLabelsData() {
  const data = await api("/api/labels");
  labels = data.labels || [];
  labelsLoaded = true;
  renderLabelSelect();
  return labels;
}

// 候補一覧の「ラベル：すべて」の選択欄
function renderLabelSelect() {
  const sel = $("listLabel");
  if (listLabel && !labelById(Number(listLabel))) listLabel = "";
  sel.innerHTML = `<option value="">ラベル：すべて</option>` + labels.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join("");
  sel.value = listLabel;
}
$("listLabel").addEventListener("change", ev => { listLabel = ev.target.value; listPage = 1; loadList(); });

// 候補のカードに付いているラベルと、付け外しのメニュー
function cardLabelsHtml(ids) {
  const on = new Set(ids);
  const chips = ids.map(labelById).filter(Boolean).map(chipHtml).join("");
  const menu = labels.length
    ? labels.map(l => `<label><input type="checkbox" class="lbl-toggle" value="${l.id}" ${on.has(l.id) ? "checked" : ""}>${chipHtml(l)}</label>`).join("")
    : `<span class="none">ラベルはまだありません。「ラベル」タブで作れます。</span>`;
  return `${chips}<details><summary>＋ ラベル</summary><div class="menu">${menu}</div></details>`;
}

async function toggleCardLabel(card, id, on, input) {
  const box = card.querySelector(".card-labels");
  const ids = (box.dataset.labels ? box.dataset.labels.split(",").map(Number) : []).filter(x => x !== id);
  if (on) ids.push(id);
  input.disabled = true;
  try {
    await api("/api/labels", { action: "assign", code: card.dataset.code, label_id: id, on });
    box.dataset.labels = ids.join(",");
    const l = labelById(id);
    if (l) l.count = Math.max(0, (l.count || 0) + (on ? 1 : -1));
    const wasOpen = box.querySelector("details").open;
    box.innerHTML = cardLabelsHtml(ids);
    box.querySelector("details").open = wasOpen;
  } catch (e) {
    input.checked = !on; input.disabled = false;
    alertInline(card.querySelector(".cand-meta"), "ラベルを保存できませんでした");
  }
}
// 開いたラベルのメニューは、外を押したら閉じる
document.addEventListener("click", ev => {
  document.querySelectorAll(".card-labels details[open]").forEach(d => { if (!d.contains(ev.target)) d.open = false; });
});

// ラベルタブ：色を選ぶボタン
function renderSwatches() {
  $("labelColors").innerHTML = LABEL_COLORS.map(c => `<button type="button" class="swatch lc-${c}" role="radio" data-color="${c}" aria-checked="${c === newLabelColor}" aria-label="${COLOR_NAME[c]}" title="${COLOR_NAME[c]}"></button>`).join("");
}
$("labelColors").addEventListener("click", ev => {
  const b = ev.target.closest(".swatch");
  if (!b) return;
  newLabelColor = b.dataset.color;
  renderSwatches();
});
renderSwatches();

async function loadLabels() {
  if (!hasDb) { labelStatus("warn", "データベースが設定されていないため、ラベルは使えません。"); return; }
  labelStatus("info", "読み込み中…");
  try { await loadLabelsData(); labelStatus("", ""); renderLabelList(); }
  catch (e) { labelStatus("bad", e.message || "読み込めませんでした。"); }
}

function renderLabelList() {
  $("labelList").innerHTML = labels.length ? labels.map(l => `
    <li data-id="${l.id}">
      <button type="button" class="open-label label-chip lc-${esc(l.color)}" title="このラベルの候補を一覧で開く">${esc(l.name)}</button>
      <span class="cnt">${l.count}件</span>
      <span class="grow"></span>
      <input class="rename" type="text" maxlength="30" value="${esc(l.name)}" aria-label="名前を変える">
      <select class="recolor" aria-label="色を変える">${LABEL_COLORS.map(c => `<option value="${c}" ${c === l.color ? "selected" : ""}>${COLOR_NAME[c]}</option>`).join("")}</select>
      <button type="button" class="small del">削除</button>
    </li>`).join("")
    : `<li class="empty">まだラベルはありません。上で名前と色を選んで作ってください。</li>`;
}
// ラベルを作った・変えた・消したあとに、一覧と選択欄を描き直す
function labelsChanged(kind, text) { labelStatus(kind, text); renderLabelList(); renderLabelSelect(); }

$("labelForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const name = $("labelName").value.trim();
  if (!name) { labelStatus("warn", "ラベルの名前を入れてください。"); $("labelName").focus(); return; }
  try {
    const { label } = await api("/api/labels", { name, color: newLabelColor });
    labels.push(label);
    $("labelName").value = "";
    labelsChanged("ok", `「${label.name}」を作りました。候補一覧の各投稿の「＋ ラベル」から付けられます。`);
  } catch (e) { labelStatus("bad", e.message || "作れませんでした。"); }
});

$("labelList").addEventListener("click", async ev => {
  const li = ev.target.closest("li[data-id]");
  if (!li) return;
  const id = Number(li.dataset.id);
  const l = labelById(id);
  if (ev.target.closest(".open-label")) {
    // このラベルの候補を、進み具合の絞り込みなしで一覧に出す
    listLabel = String(id);
    $("listLabel").value = listLabel;
    setListFilter("");
    openTab("list");
    return;
  }
  if (ev.target.closest(".del")) {
    if (!confirm(`ラベル「${l.name}」を削除しますか？\n付けている${l.count}件の候補からも外れます（候補そのものは消えません）。`)) return;
    try {
      await api("/api/labels?id=" + id, null, "DELETE");
      labels = labels.filter(x => x.id !== id);
      labelsChanged("ok", `「${l.name}」を削除しました。`);
    } catch (e) { labelStatus("bad", e.message || "削除できませんでした。"); }
  }
});

$("labelList").addEventListener("change", async ev => {
  const li = ev.target.closest("li[data-id]");
  if (!li) return;
  const id = Number(li.dataset.id);
  const l = labelById(id);
  const patch = ev.target.classList.contains("rename") ? { name: ev.target.value.trim() } : ev.target.classList.contains("recolor") ? { color: ev.target.value } : null;
  if (!patch) return;
  try {
    const { label } = await api("/api/labels", { id, ...patch }, "PATCH");
    Object.assign(l, label);
    labelsChanged("ok", "保存しました。");
  } catch (e) {
    labelStatus("bad", e.message || "保存できませんでした。");
    renderLabelList();
  }
});

// ===== 声かけ数（threads-bot の夜間処理が書いた集計を表示する） =====
const md = s => { const [, m, dd] = s.split("-").map(Number); return `${m}/${dd}`; };
const weekRange = w => `${md(w.start)}（月）〜${md(w.end)}（日）`;
const ym = s => { const [y, m] = s.split("-").map(Number); return `${y}年${m}月`; };
const DOW = "月火水木金土日";
// 表示だけ「初回声かけ」（データの値は「初回」のまま）
const kindPill = k => `<span class="or-pill ${k === "初回" ? "or-pill-first" : "or-pill-cont"}">${esc(k === "初回" ? "初回声かけ" : k)}</span>`;

async function loadOutreach() {
  const st = $("orStatus");
  if (!dbReady(st, "声かけ数は表示できません。")) return;
  try {
    renderOutreach(await api("/api/outreach"));
    st.hidden = true;
  } catch (e) {
    showMsg(st, "bad", e.message || "読み込めませんでした。");
  }
}

function renderOutreach(d) {
  orState.data = d;
  const weeks = d.weeks || [], months = d.months || [];
  const tile = (k, x, sub) => `<div class="or-tile"><span class="k">${esc(k)}</span><span class="v">${x ? Number(x.firsts) : "—"}<small> 件</small></span><span class="d">${esc(sub)}</span></div>`;
  $("orTiles").innerHTML =
    tile("今週", weeks[0], weeks[0] ? weekRange(weeks[0]) : "") +
    tile("先週", weeks[1], weeks[1] ? weekRange(weeks[1]) : "") +
    tile("今月", months[0], months[0] ? ym(months[0].ym) : "");
  // 週の行を押すと、その下に月〜日の日ごとの行が開く（最初は今週だけ開いておく）
  $("orWeeks").innerHTML = weeks.map((w, i) => {
    const open = i === 0 || i === orState.week, gid = `orDays${i}`;
    const head = `<tr class="or-week${i === 0 ? " or-cur" : ""}"><td><button type="button" class="or-toggle" aria-expanded="${open}" aria-controls="${gid}">` +
      `<span class="or-caret" aria-hidden="true">▸</span>${esc(weekRange(w))}</button></td><td class="n"><b>${Number(w.firsts)}</b></td><td class="n">${Number(w.days)}</td></tr>`;
    const days = (w.daily || []).map((day, k) => `<tr class="or-day${day.future ? " or-future" : ""}" data-group="${gid}"${open ? "" : " hidden"}>` +
      `<td>${esc(md(day.date))}（${DOW[k]}）</td><td class="n">${day.future ? "—" : Number(day.firsts)}</td><td class="n"></td></tr>`).join("");
    return head + days;
  }).join("");
  renderOutreachList();
  const row = (label, x, cur) => `<tr${cur ? ' class="or-cur"' : ""}><td>${esc(label)}</td><td class="n"><b>${Number(x.firsts)}</b></td><td class="n">${Number(x.days)}</td></tr>`;
  $("orMonths").innerHTML = months.map((m, i) => row(ym(m.ym), m, i === 0)).join("");
  const upd = d.updated_at ? new Date(d.updated_at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
  $("orNote").innerHTML = `更新 ${esc(upd)}（threads-bot の夜間処理が毎晩更新）。声かけ＝他人の投稿への返信と、自分の投稿に付いたコメントへの返信のうち、その人に初めて話しかけたもの。日数＝声かけした日の数。週を押すと日ごとの数と、その週の声かけが出ます。`;
  $("orBody").hidden = false;
}

// 選んでいる週の声かけの一覧（threads-bot の声かけ記録と同じ形）
function renderOutreachList() {
  const w = (orState.data.weeks || [])[orState.week];
  if (!w) { $("orItems").innerHTML = ""; return; }
  const all = w.items || [];
  const items = orState.showCont ? all : all.filter(x => x.kind !== "続き");
  $("orListTitle").textContent = `${weekRange(w)}の声かけ`;
  $("orListMeta").textContent = `新しい順・${items.length}件`;
  $("orShowCont").setAttribute("aria-pressed", String(orState.showCont));
  $("orShowCont").textContent = orState.showCont ? "続きのやり取りを隠す" : "続きのやり取りも表示";
  $("orItems").innerHTML = items.length ? items.map(outreachItemHtml).join("") : `<div class="empty">この週の声かけはありません。</div>`;
}

function outreachItemHtml(x) {
  const at = (x.at || "").replace("T", " ").slice(0, 16);
  const link = isThreadsUrl(x.link) ? x.link : "";
  // 「初回声かけから外す」は対象外に、「初回に戻す」は自動の判定が初回なら手直しを消す（""）
  const toggleKind = x.kind === "初回" ? "対象外" : x.kind === "対象外" && x.auto === "初回" ? "" : "初回";
  return `<article class="or-item${x.kind === "続き" || x.kind === "対象外" ? " or-item-cont" : ""}">
          <div class="or-item-head"><span class="or-at">${esc(at)}</span>${kindPill(x.kind || "初回")}
            <span class="or-item-right">${x.place === "comment" ? '<span class="or-pill or-pill-comment">コメント返し</span>' : ""}${x.to_user ? `<span class="or-to">→ @${esc(x.to_user)}</span>` : ""}</span></div>
          <p class="or-text">${esc(x.text || "")}</p>
          <div class="or-item-links">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">自分の返信を開く</a>` : ""}
            ${x.kind === "初回" && link ? `<button type="button" class="or-excl" data-link="${esc(link)}" data-kind="${toggleKind}">初回声かけから外す</button>` : ""}
            ${x.kind !== "初回" && link ? `<button type="button" class="or-excl" data-link="${esc(link)}" data-kind="${toggleKind}">初回に戻す</button>` : ""}</div>
        </article>`;
}

$("orShowCont").addEventListener("click", () => { orState.showCont = !orState.showCont; renderOutreachList(); });
// 週の行の開け閉め。開いた週の声かけを一覧に出す
$("orWeeks").addEventListener("click", ev => {
  const b = ev.target.closest(".or-toggle");
  if (!b) return;
  const open = b.getAttribute("aria-expanded") !== "true";
  b.setAttribute("aria-expanded", String(open));
  $("orWeeks").querySelectorAll(`tr[data-group="${b.getAttribute("aria-controls")}"]`).forEach(tr => { tr.hidden = !open; });
  if (open) { orState.week = Number(b.getAttribute("aria-controls").slice("orDays".length)); renderOutreachList(); }
});
// 「初回声かけから外す」「戻す」。保存すると数え直した集計が返ってくるので、それで描き直す
$("orItems").addEventListener("click", async ev => {
  const b = ev.target.closest(".or-excl");
  if (!b || orState.pending.has(b.dataset.link)) return;
  const link = b.dataset.link;
  orState.pending.add(link); b.disabled = true;
  try {
    renderOutreach(await api("/api/outreach", { link, kind: b.dataset.kind }));
  } catch (e) {
    b.disabled = false;
    alertInline(b.parentElement, "保存できませんでした");
  } finally { orState.pending.delete(link); }
});

// ===== 起動 =====
checkSession().then(() => { if (!$("app").hidden) refreshUsage(); });
