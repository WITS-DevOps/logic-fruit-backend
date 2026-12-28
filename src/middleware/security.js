import { dynamoService } from "../services/dynamoService.js";

const splitUrls = (value) => (value || "").split(",").map((url) => url.trim().replace(/\/$/, "")).filter(Boolean);

/** Websites that may use this API from a browser. */
function allowedOrigins() {
  const local = process.env.NODE_ENV === "production" ? [] : ["http://localhost:5173", "http://localhost:3000"];
  return [
    "https://logic-fruit.com",
    "https://www.logic-fruit.com",
    ...local,
    ...splitUrls(process.env.STAGING_URL),
    ...splitUrls(process.env.CLIENT_URL),
  ];
}

export const isAllowedOrigin = (origin) => allowedOrigins().includes(origin);

/**
 * Refuses changes sent by a browser from any other website.
 */
export function requireKnownOrigin(req, res, next) {
  const { origin } = req.headers;
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || !origin || isAllowedOrigin(origin)) return next();
  res.status(403).json({ success: false, message: "Requests from this website are not allowed." });
}

export function securityHeaders(req, res, next) {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  // Whitepaper pages show stored PDFs in a frame, everything else never belongs in one
  if (!/^\/(api\/upload\/media|uploads)\//.test(req.path)) {
    res.set("X-Frame-Options", "DENY");
  }
  if (req.headers["x-forwarded-proto"] === "https") {
    res.set("Strict-Transport-Security", "max-age=31536000");
  }
  next();
}

/**
 * Uploaded SVG images may contain scripts. This makes browsers show the image but never run them.
 */
export function neverRunScripts(res, contentType) {
  if (!/^(image\/(?!svg)|video\/|application\/pdf)/i.test(contentType || "")) {
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  }
}

/**
 * Keeps the content routes to their own kind of record: /blogs can only change blogs, and
 * nobody can swap the id or type of a record by sending those fields along.
 */
export function onlyOwnRecords(entityType) {
  return async (req, res, next) => {
    try {
      if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();

      if (req.body && typeof req.body === "object") {
        for (const field of ["id", "_id", "entityType", "createdAt", "updatedAt"]) delete req.body[field];
      }

      const id = decodeURIComponent(req.path.split("/")[1] || "");
      if (id === "reorder") {
        const known = new Set((await dynamoService.getAll(entityType)).flatMap((i) => [i.id, i._id, i.slug]));
        const { orderedIds } = req.body || {};
        if (!Array.isArray(orderedIds) || !orderedIds.every((item) => known.has(item))) {
          return res.status(400).json({ success: false, message: "The new order contains unknown items." });
        }
      } else if (id && req.method !== "POST") {
        const item = await dynamoService.getBySlugOrId(entityType, id);
        if (!item) return res.status(404).json({ success: false, message: "Item not found" });
        // From here on the record is addressed by its real id, so its slug can't point elsewhere
        req.url = req.url.replace(/^\/[^/?]+/, `/${encodeURIComponent(item.id || item._id)}`);
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Counts attempts per key (an address, an email, or both) and blocks when there are too many.
 */
export function createAttemptLimiter({ max, minutes }) {
  const attempts = new Map();
  const windowMs = minutes * 60 * 1000;

  return {
    isBlocked(key) {
      const entry = attempts.get(key);
      return Boolean(entry) && Date.now() - entry.since < windowMs && entry.count >= max;
    },
    add(key) {
      const time = Date.now();
      if (attempts.size > 5000) {
        for (const [k, entry] of attempts) if (time - entry.since >= windowMs) attempts.delete(k);
      }
      const entry = attempts.get(key);
      if (!entry || time - entry.since >= windowMs) attempts.set(key, { count: 1, since: time });
      else entry.count += 1;
    },
    clear(key) {
      attempts.delete(key);
    },
  };
}
