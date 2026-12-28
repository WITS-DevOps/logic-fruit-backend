import express from "express";
import { ConflictError } from "../config/adminStore.js";
import { TEAM_MODULE } from "../config/modules.js";
import {
  clearSessionCookie,
  getClientIp,
  readSessionToken,
  setSessionCookie,
} from "../middleware/adminSession.js";
import { createAttemptLimiter } from "../middleware/security.js";
import { sendOneTimePassword } from "../services/adminEmailService.js";
import {
  AccountError,
  ROLES,
  changePassword,
  createRole,
  endSession,
  inviteHandler,
  listActivity,
  listModules,
  listRoles,
  listUsers,
  recordActivity,
  removeHandler,
  removeRole,
  resetWithOneTimePassword,
  signIn,
  startSession,
  toPublicUser,
  updateHandler,
  updateOwnInfo,
  updateRole,
} from "../services/adminUserService.js";
import { MAX_PASSWORD_LENGTH } from "../services/passwordService.js";

const router = express.Router();

// Three limits together: one person mistyping, one address trying many accounts, and many
// addresses trying one account. The last is high, so nobody can easily lock someone else out.
const byAddressAndEmail = createAttemptLimiter({ max: 5, minutes: 15 });
const byAddress = createAttemptLimiter({ max: 20, minutes: 15 });
const byEmail = createAttemptLimiter({ max: 50, minutes: 15 });

const TOO_MANY = "Too many attempts. Please wait 15 minutes and try again.";

const log = (req, action, target) =>
  recordActivity({ user: req.session?.user, action, target, ip: getClientIp(req) });

/** Runs a route and turns account problems into a clear message. */
const route = (handler) => async (req, res, next) => {
  try {
    await handler(req, res);
  } catch (error) {
    if (error instanceof AccountError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    if (error instanceof ConflictError) {
      return res.status(409).json({ success: false, message: "This was changed in the meantime. Please refresh and try again." });
    }
    next(error);
  }
};

async function openSession(req, res, user, mustSetPassword) {
  setSessionCookie(req, res, await startSession(user, mustSetPassword));
  res.json({ success: true, mustSetPassword, user: await toPublicUser(user) });
}

/**
 * @route   POST /api/admin/login
 * @body    { email, password } - the password may be a one-time password
 */
router.post(
  "/login",
  route(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      throw new AccountError("Please enter your email and password.");
    }

    const ip = getClientIp(req);
    const account = email.trim().toLowerCase().slice(0, 254);
    const pair = `${ip} ${account}`;
    if (byAddressAndEmail.isBlocked(pair) || byAddress.isBlocked(ip) || byEmail.isBlocked(account)) {
      throw new AccountError(TOO_MANY, 429);
    }
    // Counted before checking, so sending many guesses at the same moment doesn't help
    byAddressAndEmail.add(pair);
    byAddress.add(ip);
    byEmail.add(account);

    try {
      if (password.length > MAX_PASSWORD_LENGTH) throw new AccountError("Incorrect email or password. Please try again.", 401);
      const { user, mustSetPassword } = await signIn(email, password);
      byAddressAndEmail.clear(pair);
      byAddress.clear(ip);
      byEmail.clear(account);
      await openSession(req, res, user, mustSetPassword);
      recordActivity({ user, action: mustSetPassword ? "Signed in with a one-time password" : "Signed in", ip });
    } catch (error) {
      if (error instanceof AccountError) recordActivity({ email: account, action: "Failed sign-in", ip });
      throw error;
    }
  })
);

/**
 * @route   POST /api/admin/logout
 */
router.post(
  "/logout",
  route(async (req, res) => {
    const token = readSessionToken(req);
    if (token) await endSession(token);
    clearSessionCookie(req, res);
    res.json({ success: true });
  })
);

/**
 * @route   GET /api/admin/me
 */
router.get(
  "/me",
  route(async (req, res) => {
    const { user, mustSetPassword } = req.session;
    res.json({ success: true, mustSetPassword, user: await toPublicUser(user) });
  })
);

/**
 * @route   PUT /api/admin/me
 * @desc    Update your own name, job title and phone
 */
router.put(
  "/me",
  route(async (req, res) => {
    const user = await updateOwnInfo(req.session.user, req.body || {});
    await log(req, "Updated their own details");
    res.json({ success: true, user: await toPublicUser(user) });
  })
);

/**
 * @route   POST /api/admin/password
 * @body    { currentPassword, newPassword } - currentPassword is not needed after a one-time password
 */
router.post(
  "/password",
  route(async (req, res) => {
    const key = `password ${req.session.user.id}`;
    if (byAddressAndEmail.isBlocked(key)) throw new AccountError(TOO_MANY, 429);
    if (!req.session.mustSetPassword) byAddressAndEmail.add(key);

    const user = await changePassword(req.session, req.body || {});
    byAddressAndEmail.clear(key);
    await log(req, req.session.mustSetPassword ? "Created their password" : "Changed their password");
    await openSession(req, res, user, false);
  })
);

// ----------------------------------------------------------------------------
// Everything below is for super admins and people with Team & Access. The service limits what the
// latter can do.
// ----------------------------------------------------------------------------
router.use((req, res, next) => {
  if (req.session?.modules.has(TEAM_MODULE) && !req.session.mustSetPassword) return next();
  res.status(403).json({ success: false, message: "Your role does not include Team & Access." });
});

async function sendInvite(res, status, { user, oneTimePassword }, isNew) {
  const emailSent = await sendOneTimePassword({ user, oneTimePassword, isNew });
  res.status(status).json({
    success: true,
    user: await toPublicUser(user),
    emailSent,
    // Only shown when the email failed, so it can be passed on personally
    ...(emailSent ? {} : { oneTimePassword }),
  });
}

/** @route GET /api/admin/users */
router.get(
  "/users",
  route(async (req, res) => {
    res.json({ success: true, data: await listUsers(req.session) });
  })
);

/**
 * @route   POST /api/admin/users
 * @desc    Invite a CMS handler. They get a one-time password by email.
 */
router.post(
  "/users",
  route(async (req, res) => {
    const invite = await inviteHandler(req.body || {}, req.session);
    await log(req, "Invited", invite.user.email);
    await sendInvite(res, 201, invite, true);
  })
);

/** @route PUT /api/admin/users/:id */
router.put(
  "/users/:id",
  route(async (req, res) => {
    const user = await updateHandler(req.params.id, req.body || {}, req.session);
    await log(req, "Updated the access of", user.email);
    res.json({ success: true, user: await toPublicUser(user) });
  })
);

/** @route DELETE /api/admin/users/:id */
router.delete(
  "/users/:id",
  route(async (req, res) => {
    const user = await removeHandler(req.params.id, req.session);
    await log(req, "Removed the access of", user.email);
    res.json({ success: true });
  })
);

/**
 * @route   POST /api/admin/users/:id/one-time-password
 * @desc    Email a new one-time password. The old password stops working at once.
 */
router.post(
  "/users/:id/one-time-password",
  route(async (req, res) => {
    const reset = await resetWithOneTimePassword(req.params.id, req.session);
    await log(req, "Sent a one-time password to", reset.user.email);
    await sendInvite(res, 200, reset, false);
  })
);

/** @route GET /api/admin/roles */
router.get(
  "/roles",
  route(async (req, res) => {
    res.json({ success: true, data: await listRoles(req.session), modules: listModules(req.session) });
  })
);

/**
 * @route   POST /api/admin/roles
 * @body    { name, modules: ["blogs", "jobs"] }
 */
router.post(
  "/roles",
  route(async (req, res) => {
    const role = await createRole(req.body || {}, req.session);
    await log(req, "Created the role", `${role.name}: ${role.modules.join(", ")}`);
    res.status(201).json({ success: true });
  })
);

/** @route PUT /api/admin/roles/:id */
router.put(
  "/roles/:id",
  route(async (req, res) => {
    const role = await updateRole(req.params.id, req.body || {}, req.session);
    await log(req, "Updated the role", `${role.name}: ${role.modules.join(", ")}`);
    res.json({ success: true });
  })
);

/** @route DELETE /api/admin/roles/:id */
router.delete(
  "/roles/:id",
  route(async (req, res) => {
    const role = await removeRole(req.params.id, req.session);
    await log(req, "Deleted the role", role.name);
    res.json({ success: true });
  })
);

/** @route GET /api/admin/activity - super admins only, as it also shows what team managers did */
router.get(
  "/activity",
  route(async (req, res) => {
    if (req.session.user.role !== ROLES.SUPER_ADMIN) throw new AccountError("Only a super admin can do this.", 403);
    res.json({ success: true, data: await listActivity(200) });
  })
);

export default router;
