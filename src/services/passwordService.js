import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);

// 64 MB and about 0.2s per check: cheap for one login, very expensive for someone guessing
const COST = { N: 2 ** 16, r: 8, p: 2, maxmem: 128 * 1024 * 1024 };

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

// The server is small, so only two password checks use memory at the same time
let running = 0;
const queue = [];
async function limited(task) {
  if (running >= 2) await new Promise((resolve) => queue.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    queue.shift()?.();
  }
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await limited(() => scrypt(password.normalize("NFKC"), salt, 32, COST));
  return `${salt.toString("base64url")}.${hash.toString("base64url")}`;
}

// Compared against when there is no such account, so the answer takes equally long
const NO_ACCOUNT_HASH = `${"A".repeat(22)}.${"A".repeat(43)}`;

export async function passwordMatches(password, stored) {
  const [salt, expected] = (stored || NO_ACCOUNT_HASH).split(".").map((s) => Buffer.from(s, "base64url"));
  const actual = await limited(() => scrypt(password.normalize("NFKC"), salt, 32, COST));
  return crypto.timingSafeEqual(actual, expected) && Boolean(stored);
}

/**
 * A one-time password that is easy to read out and type: no 0/O or 1/l/I.
 */
export function createOneTimePassword() {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const pick = () => letters[crypto.randomInt(letters.length)];
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, pick).join("")).join("-");
}

const TOO_COMMON = ["password", "qwerty", "welcome", "letmein", "iloveyou", "admin", "logicfruit", "logic-fruit", "123456", "abcdef"];

/**
 * Returns what is wrong with a new password, or an empty string when it is fine.
 */
export function describePasswordProblem(password, user) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((k) => k.test(password)).length;
  if (kinds < 3) {
    return "Mix at least three of these: small letters, capital letters, numbers, symbols.";
  }
  if (new Set(password).size < 6) {
    return "This password repeats the same characters too much.";
  }
  const lower = password.toLowerCase();
  const personal = [user.email.split("@")[0], ...user.name.split(/\s+/)]
    .map((part) => part.toLowerCase())
    .filter((part) => part.length >= 4);
  if (personal.some((part) => lower.includes(part))) {
    return "Don't use your name or email in your password.";
  }
  if (TOO_COMMON.some((word) => lower.includes(word))) {
    return "This password is too easy to guess. Avoid common words such as \"password\".";
  }
  return "";
}
