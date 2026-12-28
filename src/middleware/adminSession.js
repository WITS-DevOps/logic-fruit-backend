import { canUploadAnywhere, findModuleOfPath, isSharedPath, isUploadPath } from "../config/modules.js";
import { ROLES, findSession, recordActivity } from "../services/adminUserService.js";

/**
 * How the CMS login travels: the session lives in a cookie that scripts on the page cannot
 * read (HttpOnly) and that browsers never send from another website (SameSite). The CMS also
 * adds the X-CMS-Request header, which other websites are not able to do.
 */
const CMS_HEADER = "x-cms-request";

// nginx sets this header. "__Host-" cookies are only accepted over HTTPS and for this exact host.
const isHttps = (req) => req.headers["x-forwarded-proto"] === "https";
const cookieName = (req) => (isHttps(req) ? "__Host-lft_admin" : "lft_admin");

function cookieOptions(req) {
  // A CMS on another domain than its API (e.g. a Vercel preview) needs ADMIN_COOKIE_SAMESITE=none
  const sameSite = process.env.ADMIN_COOKIE_SAMESITE === "none" && isHttps(req) ? "none" : "strict";
  return { httpOnly: true, secure: isHttps(req), sameSite, path: "/" };
}

export function setSessionCookie(req, res, token) {
  res.cookie(cookieName(req), token, cookieOptions(req));
}

export function clearSessionCookie(req, res) {
  res.clearCookie(cookieName(req), cookieOptions(req));
}

export function readSessionToken(req) {
  const wanted = `${cookieName(req)}=`;
  const cookie = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(wanted));
  return cookie ? cookie.slice(wanted.length) : "";
}

// nginx sets X-Real-IP itself. X-Forwarded-For can be made up by the visitor.
export function getClientIp(req) {
  const ip = String(req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown");
  return ip.replace(/^::ffff:/, "").slice(0, 60);
}

// Everything the public website needs. Any route not listed here requires a login.
const PUBLIC_ROUTES = [
  ["GET", /^\/(health|sitemap\.xml)$/],
  ["GET", /^\/upload\/media\/.+/],
  ["GET", /^\/(blogs|news|whitepapers|products|jobs)(\/[^/]+)?$/],
  ["POST", /^\/(inquiries|consents)$/],
  ["POST", /^\/admin\/(login|logout)$/],
];

// All that is possible between using a one-time password and choosing a new one
const SETUP_ROUTES = [
  ["GET", /^\/admin\/me$/],
  ["POST", /^\/admin\/(password|logout)$/],
];

function isListed(routes, req) {
  const method = req.method === "HEAD" ? "GET" : req.method;
  const path = req.path.replace(/(.)\/$/, "$1");
  return routes.some(([m, pattern]) => m === method && pattern.test(path));
}

const refuse = (res, status, message) => res.status(status).json({ success: false, message });

/** Whether the roles of this person include the part of the CMS a request is for. */
function isWithinRoles(session, req) {
  if (session.user.role === ROLES.SUPER_ADMIN || isSharedPath(req.path)) return true;
  if (isUploadPath(req.path)) return canUploadAnywhere(session.modules);
  const module = findModuleOfPath(req.path);
  return Boolean(module) && session.modules.has(module.id);
}

/**
 * Guards the whole API: public routes stay open, everything else needs a login.
 */
export async function protectApi(req, res, next) {
  try {
    const usesCms = req.headers[CMS_HEADER] === "1";
    const token = usesCms ? readSessionToken(req) : "";
    const session = token ? await findSession(token) : null;
    const isSignInOrOut = /^\/admin\/(login|logout)\/?$/.test(req.path);

    if (session && !isSignInOrOut) {
      if (session.mustSetPassword && !isListed(SETUP_ROUTES, req)) {
        return refuse(res, 403, "Please create your new password first.");
      }
      req.session = session;
      res.set("Cache-Control", "no-store");
      if (isWithinRoles(session, req)) {
        req.isAdmin = !session.mustSetPassword;
        logContentChange(req, res);
        return next();
      }
      // Outside their roles people can do exactly what every visitor of the website can
      if (!isListed(PUBLIC_ROUTES, req)) {
        return refuse(res, 403, "Your role does not include this part of the CMS. Please ask your super admin.");
      }
      return continueAsVisitor(req, next);
    }

    // The CMS is told that its session has ended even on public routes. Otherwise people would
    // just see their drafts disappear instead of being asked to sign in again.
    if ((usesCms && !isSignInOrOut) || !isListed(PUBLIC_ROUTES, req)) {
      if (token) clearSessionCookie(req, res);
      return refuse(res, 401, "Please sign in to the CMS to continue.");
    }

    continueAsVisitor(req, next);
  } catch (error) {
    next(error);
  }
}

// Visitors only ever get published content, whatever they ask for
function continueAsVisitor(req, next) {
  if (req.query.status) req.query.status = "published";
  delete req.query.preview;
  next();
}

// Writes every successful change to the activity log. Account changes log themselves, in words.
function logContentChange(req, res) {
  if (["GET", "HEAD"].includes(req.method) || /^\/admin\/|\/preview\/?$/.test(req.path)) return;
  const action = { POST: "Added content", DELETE: "Deleted content" }[req.method] || "Updated content";
  const entry = { user: req.session.user, action, target: req.path.slice(1), ip: getClientIp(req) };
  res.on("finish", () => {
    if (res.statusCode < 400) recordActivity(entry);
  });
}
