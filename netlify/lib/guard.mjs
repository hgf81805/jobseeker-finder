import { currentUser, ACCOUNTS } from "./auth.mjs";
import { logAccess } from "./access.mjs";
import { unauthorized, forbidden } from "./http.mjs";

// ログイン中のアカウントを確かめる。だめなら { res } に返す応答が入る
// action を渡すと、断ったことをアクセス記録に残す
export async function requireUser(req, context, action) {
  const owner = currentUser(req);
  if (owner) return { owner };
  if (action) await logAccess(req, context, action, false);
  return { res: unauthorized() };
}

// メインアカウント（管理ページを開けるアカウント）だけ通す
export async function requireAdmin(req, context, action) {
  const owner = currentUser(req);
  const res = !owner ? unauthorized() : !ACCOUNTS[owner].admin ? forbidden() : null;
  if (!res) return { owner };
  if (action) await logAccess(req, context, action, false);
  return { res };
}

// ログイン中のアカウントのデータだけを読み書きするための PostgREST の条件
export const ownerFilter = owner => `owner=eq.${owner}`;
