// Creates a super admin, or gives an existing one a new one-time password.
// Only possible on the server itself, never through the API.
//   node scripts/create-super-admin.mjs "Full Name" name@company.com
//   node scripts/create-super-admin.mjs --reset name@company.com
import "dotenv/config";
import { createSuperAdmin, recordActivity, resetSuperAdmin } from "../src/services/adminUserService.js";

const [first, email] = process.argv.slice(2);
if (!first || !email) {
  console.error('Usage: node scripts/create-super-admin.mjs "Full Name" name@company.com');
  process.exit(1);
}

try {
  const { user, oneTimePassword } =
    first === "--reset" ? await resetSuperAdmin(email) : await createSuperAdmin({ name: first, email });
  await recordActivity({ user, action: first === "--reset" ? "Reset on the server" : "Created on the server" });
  console.log(`Super admin:       ${user.name} <${user.email}>`);
  console.log(`One-time password: ${oneTimePassword}`);
  console.log("It works once, within 24 hours. A new password has to be chosen right after signing in.");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
