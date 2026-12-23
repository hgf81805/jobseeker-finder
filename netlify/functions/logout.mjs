import { logAccess } from "../lib/access.mjs";
import { clearedCookie } from "../lib/auth.mjs";
import { json } from "../lib/http.mjs";

export default async (req, context) => {
  await logAccess(req, context, "logout");
  return json(200, { ok: true }, { "Set-Cookie": clearedCookie });
};

export const config = { path: "/api/logout" };
