import crypto from "crypto";
import { adminStore, ConflictError } from "../config/adminStore.js";
import { MODULES, TEAM_MODULE } from "../config/modules.js";
import {
  createOneTimePassword,
  describePasswordProblem,
  hashPassword,
  passwordMatches,
} from "./passwordService.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PASSWORD_VALID_DAYS = 90;
const ONE_TIME_PASSWORD_HOURS = 24;
const SESSION_HOURS = 12;
const SESSION_IDLE_HOURS = 2;
const SETUP_SESSION_MINUTES = 30;
const REMEMBERED_PASSWORDS = 5;
const ACTIVITY_DAYS = 365;

export const ROLES = { SUPER_ADMIN: "super_admin", CMS_HANDLER: "cms_handler" };

/** An error whose message is meant to be shown to the person using the CMS. */
export class AccountError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const now = () => new Date().toISOString();
const inFuture = (ms) => new Date(Date.now() + ms).toISOString();
const isPast = (iso) => !iso || Date.parse(iso) <= Date.now();

// DynamoDB deletes records by itself once this time (in seconds) has passed
const expiresAfter = (ms) => Math.ceil((Date.now() + ms) / 1000);

// ----------------------------------------------------------------------------
// Input
// ----------------------------------------------------------------------------
function cleanText(value, label, { max = 80, required = false } = {}) {
  const text = typeof value === "string" ? value.replace(/[\p{Cc}<>]/gu, "").replace(/\s+/g, " ").trim() : "";
  if (required && !text) throw new AccountError(`Please enter the ${label}.`);
  if (text.length > max) throw new AccountError(`The ${label} is too long (${max} characters at most).`);
  return text;
}

export function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) {
    throw new AccountError("Please enter a valid email address.");
  }
  return email;
}

function readBasicInfo({ name, jobTitle, phone }) {
  return {
    name: cleanText(name, "name", { required: true }),
    jobTitle: cleanText(jobTitle, "job title"),
    phone: cleanText(phone, "phone number", { max: 30 }),
  };
}

// ----------------------------------------------------------------------------
// Users
// ----------------------------------------------------------------------------
function passwordExpiresAt(user) {
  if (user.role === ROLES.SUPER_ADMIN || !user.passwordChangedAt) return null;
  return new Date(Date.parse(user.passwordChangedAt) + PASSWORD_VALID_DAYS * DAY).toISOString();
}

function isPasswordExpired(user) {
  const expiresAt = passwordExpiresAt(user);
  return Boolean(expiresAt) && isPast(expiresAt);
}

function describeStatus(user) {
  if (user.suspended) return "suspended";
  if (user.oneTimeHash) return isPast(user.oneTimeExpiresAt) ? "invite_expired" : "invited";
  if (!user.passwordHash) return "setup_pending";
  return isPasswordExpired(user) ? "password_expired" : "active";
}

// The ids of all modules this person can use: everything their roles allow, taken together
function allowedModules(user, roles) {
  if (user.role === ROLES.SUPER_ADMIN) return MODULES.map((m) => m.id);
  const own = roles.filter((role) => user.roleIds?.includes(role.id));
  return MODULES.map((m) => m.id).filter((id) => own.some((role) => role.modules.includes(id)));
}

/**
 * What someone may hand out. Super admins: everything. Others with Team & Access: only modules
 * they have themselves, and never Team & Access. So nobody can raise themselves, not even
 * through a second account.
 */
function canGrant(session, modules) {
  if (session.user.role === ROLES.SUPER_ADMIN) return true;
  return (
    session.modules.has(TEAM_MODULE) &&
    modules.every((id) => id !== TEAM_MODULE && session.modules.has(id))
  );
}

function canManageUser(session, user, roles) {
  return (
    user.role === ROLES.CMS_HANDLER &&
    user.id !== session.user.id &&
    canGrant(session, allowedModules(user, roles))
  );
}

function requireGrant(session, modules) {
  if (!canGrant(session, modules)) {
    throw new AccountError("You can only manage access that you have yourself. Please ask your super admin.", 403);
  }
}

/** The only shape in which a user ever leaves the backend. Hashes stay inside. */
export async function toPublicUser(user) {
  return describeUser(user, await adminStore().list("role"));
}

function describeUser(user, roles) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    jobTitle: user.jobTitle,
    phone: user.phone,
    role: user.role,
    roles: roles.filter((role) => user.roleIds?.includes(role.id)).map(({ id, name }) => ({ id, name })),
    modules: allowedModules(user, roles),
    status: describeStatus(user),
    passwordExpiresAt: passwordExpiresAt(user),
    oneTimeExpiresAt: user.oneTimeHash ? user.oneTimeExpiresAt : null,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
  };
}

async function findByEmail(email) {
  const link = await adminStore().get("email", email);
  return link ? adminStore().get("user", link.userId) : null;
}

export async function listUsers(session) {
  const [users, roles] = await Promise.all([adminStore().list("user"), adminStore().list("role")]);
  return users.sort((a, b) => a.name.localeCompare(b.name)).map((user) => ({
    ...describeUser(user, roles),
    canManage: canManageUser(session, user, roles),
  }));
}

// ----------------------------------------------------------------------------
// Roles: a name plus the modules it opens. People can have several.
// ----------------------------------------------------------------------------
/** The modules a role can include, and which of them this person may hand out. */
export function listModules(session) {
  return MODULES.map(({ id, label }) => ({ id, label, canGrant: canGrant(session, [id]) }));
}

export async function listRoles(session) {
  const [roles, users] = await Promise.all([adminStore().list("role"), adminStore().list("user")]);
  return roles
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ id, name, modules }) => ({
      id,
      name,
      modules,
      people: users.filter((user) => user.roleIds?.includes(id)).length,
      canManage: canGrant(session, modules),
    }));
}

function readRole({ name, modules }) {
  const wanted = Array.isArray(modules) ? modules : [];
  if (wanted.some((id) => !MODULES.some((m) => m.id === id))) throw new AccountError("Unknown module.");
  if (!wanted.length) throw new AccountError("Please choose at least one module.");
  return {
    name: cleanText(name, "role name", { max: 40, required: true }),
    modules: MODULES.map((m) => m.id).filter((id) => wanted.includes(id)),
  };
}

const roleNameKey = (name) => name.toLowerCase();

async function reserveRoleName(name, roleId) {
  try {
    await adminStore().create({ kind: "role_name", id: roleNameKey(name), roleId });
  } catch (error) {
    if (error instanceof ConflictError) throw new AccountError("There is already a role with this name.", 409);
    throw error;
  }
}

async function getRole(id) {
  const role = await adminStore().get("role", String(id));
  if (!role) throw new AccountError("This role no longer exists.", 404);
  return role;
}

export async function createRole(details, session) {
  const role = { kind: "role", id: crypto.randomUUID(), ...readRole(details), createdAt: now() };
  requireGrant(session, role.modules);
  await reserveRoleName(role.name, role.id);
  return adminStore().create(role);
}

export async function updateRole(id, details, session) {
  const role = await getRole(id);
  const changes = readRole(details);
  requireGrant(session, [...role.modules, ...changes.modules]);
  const isRenamed = roleNameKey(changes.name) !== roleNameKey(role.name);
  if (isRenamed) await reserveRoleName(changes.name, role.id);
  const updated = await adminStore().update("role", role.id, changes);
  if (isRenamed) await adminStore().remove("role_name", roleNameKey(role.name));
  return updated;
}

/** People keep their account but lose what this role allowed. */
export async function removeRole(id, session) {
  const role = await getRole(id);
  requireGrant(session, role.modules);
  await adminStore().remove("role", role.id);
  await adminStore().remove("role_name", roleNameKey(role.name));
  return role;
}

async function readRoleIds(roleIds, session) {
  const wanted = Array.isArray(roleIds) ? [...new Set(roleIds)] : [];
  const roles = await adminStore().list("role");
  if (wanted.some((id) => !roles.some((role) => role.id === id))) {
    throw new AccountError("One of the chosen roles no longer exists. Please refresh and try again.");
  }
  requireGrant(session, roles.filter((role) => wanted.includes(role.id)).flatMap((role) => role.modules));
  return wanted;
}

async function createUser(details, role, createdBy, roleIds = []) {
  const email = normalizeEmail(details.email);
  const oneTimePassword = createOneTimePassword();
  const user = {
    kind: "user",
    id: crypto.randomUUID(),
    email,
    ...readBasicInfo(details),
    role,
    roleIds,
    suspended: false,
    passwordHash: null,
    previousHashes: [],
    passwordChangedAt: null,
    oneTimeHash: await hashPassword(oneTimePassword),
    oneTimeExpiresAt: inFuture(ONE_TIME_PASSWORD_HOURS * HOUR),
    sessionVersion: 1,
    lastLoginAt: null,
    createdAt: now(),
    createdBy,
  };

  // Reserving the email first makes it impossible to end up with two accounts for it
  try {
    await adminStore().create({ kind: "email", id: email, userId: user.id });
  } catch (error) {
    if (error instanceof ConflictError) {
      throw new AccountError("Someone with this email address already has access.", 409);
    }
    throw error;
  }
  await adminStore().create(user);
  return { user, oneTimePassword };
}

/** New people always start with a role, so there has to be one first. */
export async function inviteHandler(details, session) {
  const roleIds = await readRoleIds(details.roleIds, session);
  if (!roleIds.length) throw new AccountError("Please choose at least one role for this person.");
  return createUser(details, ROLES.CMS_HANDLER, session.user.id, roleIds);
}

/** Only used by scripts/create-super-admin.mjs. No API route can create a super admin. */
export function createSuperAdmin(details) {
  return createUser(details, ROLES.SUPER_ADMIN, "server");
}

// Super admins can be managed by nobody but themselves
async function getHandler(id, session) {
  const user = await adminStore().get("user", String(id));
  if (!user || user.role !== ROLES.CMS_HANDLER) throw new AccountError("This person no longer has access.", 404);
  if (!canManageUser(session, user, await adminStore().list("role"))) {
    throw new AccountError("Only a super admin can manage this person.", 403);
  }
  return user;
}

export async function updateHandler(id, details, session) {
  const user = await getHandler(id, session);
  const email = normalizeEmail(details.email);
  const suspended = details.suspended === true;
  const info = readBasicInfo(details);
  const roleIds = details.roleIds === undefined ? user.roleIds || [] : await readRoleIds(details.roleIds, session);

  if (email !== user.email) {
    try {
      await adminStore().create({ kind: "email", id: email, userId: user.id });
    } catch (error) {
      if (error instanceof ConflictError) {
        throw new AccountError("Someone with this email address already has access.", 409);
      }
      throw error;
    }
  }

  // A new email address or a suspension ends every open session
  const endSessions = email !== user.email || (suspended && !user.suspended);
  const updated = await adminStore().update("user", user.id, {
    ...info,
    email,
    roleIds,
    suspended,
    sessionVersion: user.sessionVersion + (endSessions ? 1 : 0),
  });
  if (email !== user.email) await adminStore().remove("email", user.email);
  return updated;
}

export async function removeHandler(id, session) {
  const user = await getHandler(id, session);
  // Without its user, every session of this person is refused at once
  await adminStore().remove("user", user.id);
  await adminStore().remove("email", user.email);
  return user;
}

/** Issues a new one-time password. The old password and all sessions stop working. */
export async function resetWithOneTimePassword(id, session) {
  const user = await getHandler(id, session);
  return issueOneTimePassword(user);
}

export async function issueOneTimePassword(user) {
  const oneTimePassword = createOneTimePassword();
  const updated = await adminStore().update("user", user.id, {
    oneTimeHash: await hashPassword(oneTimePassword),
    oneTimeExpiresAt: inFuture(ONE_TIME_PASSWORD_HOURS * HOUR),
    passwordHash: null,
    previousHashes: [user.passwordHash, ...user.previousHashes].filter(Boolean).slice(0, REMEMBERED_PASSWORDS),
    sessionVersion: user.sessionVersion + 1,
  });
  return { user: updated, oneTimePassword };
}

export async function resetSuperAdmin(emailInput) {
  const user = await findByEmail(normalizeEmail(emailInput));
  if (!user || user.role !== ROLES.SUPER_ADMIN) throw new AccountError("There is no super admin with this email address.");
  return issueOneTimePassword(user);
}

export async function updateOwnInfo(user, details) {
  return adminStore().update("user", user.id, readBasicInfo(details));
}

// ----------------------------------------------------------------------------
// Signing in
// ----------------------------------------------------------------------------
const WRONG_LOGIN = "Incorrect email or password. Please try again.";

export async function signIn(emailInput, password) {
  let user = null;
  try {
    user = await findByEmail(normalizeEmail(emailInput));
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
  }

  const usesOneTime = Boolean(user?.oneTimeHash);
  const isRight = await passwordMatches(password, user?.oneTimeHash || user?.passwordHash);
  if (!isRight) throw new AccountError(WRONG_LOGIN, 401);

  // From here on the password was right, so it is safe to explain what is wrong
  if (user.suspended) {
    throw new AccountError("Your access is paused. Please contact your super admin.", 403);
  }

  if (usesOneTime) {
    if (isPast(user.oneTimeExpiresAt)) {
      throw new AccountError("This one-time password has expired. Please ask your super admin for a new one.", 403);
    }
    // Used up now. If two people try it at the same moment, only one gets through.
    try {
      user = await adminStore().update(
        "user",
        user.id,
        { oneTimeHash: null, oneTimeExpiresAt: null, lastLoginAt: now() },
        { oneTimeHash: user.oneTimeHash }
      );
    } catch (error) {
      if (error instanceof ConflictError) throw new AccountError(WRONG_LOGIN, 401);
      throw error;
    }
    return { user, mustSetPassword: true };
  }

  if (isPasswordExpired(user)) {
    throw new AccountError(
      `Your password is more than ${PASSWORD_VALID_DAYS} days old and has expired. Please ask your super admin for a one-time password.`,
      403
    );
  }

  user = await adminStore().update("user", user.id, { lastLoginAt: now() });
  return { user, mustSetPassword: false };
}

export async function changePassword(session, { currentPassword, newPassword }) {
  const { user } = session;

  if (!session.mustSetPassword) {
    const isRight = typeof currentPassword === "string" && (await passwordMatches(currentPassword, user.passwordHash));
    if (!isRight) throw new AccountError("Your current password is not correct.", 403);
  }

  const problem = describePasswordProblem(newPassword, user);
  if (problem) throw new AccountError(problem);

  const used = [user.passwordHash, ...user.previousHashes].filter(Boolean);
  for (const hash of used) {
    if (await passwordMatches(newPassword, hash)) {
      throw new AccountError(`Please choose a password you haven't used for your last ${REMEMBERED_PASSWORDS} passwords.`);
    }
  }

  // Ends every session of this person, including one an intruder might have
  return adminStore().update(
    "user",
    user.id,
    {
      passwordHash: await hashPassword(newPassword),
      previousHashes: used.slice(0, REMEMBERED_PASSWORDS),
      passwordChangedAt: now(),
      sessionVersion: user.sessionVersion + 1,
    },
    { sessionVersion: user.sessionVersion }
  );
}

// ----------------------------------------------------------------------------
// Sessions. Only a fingerprint of the token is stored, so the database alone is no use
// to someone who wants to get in.
// ----------------------------------------------------------------------------
const fingerprint = (token) => crypto.createHash("sha256").update(token).digest("base64url");

export async function startSession(user, mustSetPassword) {
  const token = crypto.randomBytes(32).toString("base64url");
  const length = mustSetPassword ? SETUP_SESSION_MINUTES * MINUTE : SESSION_HOURS * HOUR;
  await adminStore().create({
    kind: "session",
    id: fingerprint(token),
    userId: user.id,
    sessionVersion: user.sessionVersion,
    mustSetPassword,
    lastSeenAt: now(),
    expiresAt: inFuture(length),
    ttl: expiresAfter(length),
  });
  return token;
}

export async function findSession(token) {
  const session = await adminStore().get("session", fingerprint(token));
  if (!session || isPast(session.expiresAt)) return null;
  if (Date.parse(session.lastSeenAt) + SESSION_IDLE_HOURS * HOUR < Date.now()) return null;

  const user = await adminStore().get("user", session.userId);
  if (!user || user.suspended || user.sessionVersion !== session.sessionVersion) return null;
  if (!session.mustSetPassword && isPasswordExpired(user)) return null;

  if (Date.parse(session.lastSeenAt) + 5 * MINUTE < Date.now()) {
    await adminStore()
      .update("session", session.id, { lastSeenAt: now() })
      .catch(() => {}); // signed out in the meantime
  }

  // Read every time, so a change of someone's roles applies to their very next click
  const roles = user.role === ROLES.SUPER_ADMIN ? [] : await adminStore().list("role");
  return {
    user,
    mustSetPassword: session.mustSetPassword,
    modules: new Set(allowedModules(user, roles)),
  };
}

export async function endSession(token) {
  await adminStore().remove("session", fingerprint(token));
}

// ----------------------------------------------------------------------------
// Activity log
// ----------------------------------------------------------------------------
export async function recordActivity({ user, email, action, target = "", ip = "" }) {
  try {
    await adminStore().create({
      kind: "activity",
      id: `${now()}-${crypto.randomBytes(4).toString("hex")}`,
      userId: user?.id || null,
      name: user?.name || "",
      email: user?.email || String(email || "").slice(0, 254),
      action,
      target: String(target).slice(0, 200),
      ip,
      ttl: expiresAfter(ACTIVITY_DAYS * DAY),
    });
  } catch (error) {
    console.error("⚠️ Could not record CMS activity:", error.message);
  }
}

export async function listActivity(limit) {
  const items = await adminStore().list("activity", { limit, newestFirst: true });
  return items.map(({ id, name, email, action, target, ip }) => ({
    id,
    at: id.slice(0, 24),
    name,
    email,
    action,
    target,
    ip,
  }));
}
