import { logAccess } from "../lib/access.mjs";
import { checkCredentials, sessionCookie } from "../lib/auth.mjs";
import { json, readJson, methodNotAllowed } from "../lib/http.mjs";

export default async (req, context) => {
  if (req.method !== "POST") return methodNotAllowed();
  const { email, password, keep } = await readJson(req);
  const owner = checkCredentials(email || "", password || "");
  if (!owner) {
    await logAccess(req, context, "login", false);
    await new Promise(r => setTimeout(r, 600));
    return json(401, { error: "invalid", message: "メールアドレスかパスワードが違います。" });
  }
  await logAccess(req, context, "login", true, owner);
  return json(200, { ok: true }, { "Set-Cookie": sessionCookie(!!keep, owner) });
};

export const config = { path: "/api/login" };
