import crypto from "crypto";

const SESSION_HOURS = 12;

// Without ADMIN_SESSION_SECRET, sessions still work but end whenever the server restarts.
const fallbackSecret = crypto.randomBytes(32).toString("hex");

export function getConfiguredPasscode() {
  return (
    process.env.ADMIN_PASSCODE ||
    process.env.ADMIN_PORTAL_PASSCODE ||
    process.env.CMS_PASSCODE ||
    ""
  );
}

// The passcode is part of the signature, so changing it signs everyone out.
function sign(payload) {
  const secret = process.env.ADMIN_SESSION_SECRET || fallbackSecret;
  return crypto
    .createHmac("sha256", secret)
    .update(`${payload}.${getConfiguredPasscode()}`)
    .digest("base64url");
}

/**
 * Creates the session token returned by POST /api/admin/verify.
 */
export function createAdminSession() {
  const expiresAt = Date.now() + SESSION_HOURS * 60 * 60 * 1000;
  const payload = `${expiresAt}.${crypto.randomBytes(16).toString("base64url")}`;
  return { token: `${payload}.${sign(payload)}`, expiresAt };
}

/**
 * Checks the "Authorization: Bearer <token>" header.
 */
export function hasAdminSession(req) {
  if (!getConfiguredPasscode()) return false;

  const [, token] = /^Bearer (\S+)$/i.exec(req.headers.authorization || "") || [];
  if (!token) return false;

  const cut = token.lastIndexOf(".");
  const payload = token.slice(0, cut);
  const given = Buffer.from(token.slice(cut + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return false;
  }
  return Number(payload.split(".")[0]) > Date.now();
}

// Everything the public website needs. Any route not listed here requires an admin session.
const PUBLIC_ROUTES = [
  ["GET", /^\/(health|sitemap\.xml)$/],
  ["GET", /^\/upload\/media\/.+/],
  ["GET", /^\/(blogs|news|whitepapers|products|jobs)(\/[^/]+)?$/],
  ["POST", /^\/(inquiries|consents)$/],
  ["POST", /^\/admin\/verify$/],
];

function isPublicRoute(req) {
  const method = req.method === "HEAD" ? "GET" : req.method;
  const path = req.path.replace(/(.)\/$/, "$1");
  return PUBLIC_ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

/**
 * Guards the whole API: public routes stay open, everything else needs an admin session.
 */
export function protectApi(req, res, next) {
  req.isAdmin = hasAdminSession(req);
  if (req.isAdmin) return next();

  // An expired session is reported even on public routes. Otherwise an admin would just see
  // their drafts disappear instead of being asked to sign in again.
  const isExpiredSession = Boolean(req.headers.authorization);
  if (isExpiredSession || !isPublicRoute(req)) {
    return res.status(401).json({
      success: false,
      message: "Please unlock the CMS portal to continue.",
    });
  }

  // Visitors only ever get published content, whatever they ask for
  if (req.query.status) req.query.status = "published";
  delete req.query.preview;
  next();
}
