import { sendEmail } from "./emailService.js";

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function portalUrl() {
  const site = process.env.FRONTEND_URL || "https://www.logic-fruit.com";
  return `${site.replace(/\/$/, "")}/lft-admin-portal`;
}

/**
 * Emails a one-time password. Returns false when it could not be sent, so the super admin can
 * be told to pass it on personally.
 */
export async function sendOneTimePassword({ user, oneTimePassword, isNew }) {
  const url = portalUrl();
  const intro = isNew
    ? "You have been given access to the Logic Fruit CMS Studio."
    : "Your Logic Fruit CMS Studio password has been reset by your super admin.";

  const html = `
<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;max-width:560px">
  <p>Hello ${escapeHtml(user.name)},</p>
  <p>${intro}</p>
  <p style="margin:24px 0">
    <a href="${url}" style="background:#1d6bf3;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:bold">Open CMS Studio</a>
  </p>
  <p>Sign in with your email address and this one-time password:</p>
  <p style="font-family:Consolas,monospace;font-size:20px;letter-spacing:1px;background:#f3f4f6;padding:12px 16px;border-radius:6px"><strong>${oneTimePassword}</strong></p>
  <p>It works only once and expires in 24 hours. You will be asked to create your own password right away.</p>
  <p style="color:#6b7280;font-size:13px">If the button does not work, open ${url}<br>
  Logic Fruit will never ask you for your password. If you did not expect this email, please tell your super admin.</p>
</div>`;

  try {
    const result = await sendEmail({
      to: user.email,
      subject: isNew ? "Your access to Logic Fruit CMS Studio" : "Your new one-time password for Logic Fruit CMS Studio",
      html,
    });
    return !result?.skipped;
  } catch (error) {
    console.error("⚠️ Could not email a one-time password:", error.message);
    return false;
  }
}
