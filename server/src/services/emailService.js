const nodemailer = require("nodemailer");

let transporter;
let testTransporter = null;

function getSmtpConfig() {
    const user = String(process.env.SMTP_USER || "").trim();
    const pass = String(process.env.SMTP_PASS || "").replace(/\s+/g, "");
    if (!user || !pass) return null;

    const port = Number(process.env.SMTP_PORT || 465);
    const secure = process.env.SMTP_SECURE
        ? String(process.env.SMTP_SECURE).toLowerCase() === "true"
        : port === 465;

    return {
        host: process.env.SMTP_HOST || "smtp.gmail.com",
        port,
        secure,
        auth: { user, pass },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000,
        tls: { minVersion: "TLSv1.2" }
    };
}

function isEmailConfigured() {
    return Boolean(testTransporter || getSmtpConfig());
}

function getTransporter() {
    if (testTransporter) return testTransporter;
    const config = getSmtpConfig();
    if (!config) return null;
    if (!transporter) transporter = nodemailer.createTransport(config);
    return transporter;
}

function getFromAddress() {
    if (process.env.EMAIL_FROM) return process.env.EMAIL_FROM;
    const user = String(process.env.SMTP_USER || "").trim();
    return user ? `LedgerLoop <${user}>` : "LedgerLoop <no-reply@localhost>";
}

function getAppBaseUrl() {
    const value = process.env.APP_BASE_URL || process.env.CLIENT_ORIGIN || "http://localhost:5173";
    return value.split(",")[0].trim().replace(/\/$/, "");
}

function createVerificationUrl(rawToken) {
    // Put the one-time token in the URL fragment. Fragments are not sent to web
    // servers in HTTP requests, reducing exposure in access logs and referrers.
    return `${getAppBaseUrl()}/verify-email#token=${encodeURIComponent(rawToken)}`;
}

async function sendVerificationEmail({ to, name, rawToken }) {
    const mailer = getTransporter();
    if (!mailer) {
        const error = new Error("Email delivery is not configured. Set SMTP_USER and SMTP_PASS.");
        error.code = "EMAIL_NOT_CONFIGURED";
        throw error;
    }

    const verificationUrl = createVerificationUrl(rawToken);
    const safeName = escapeHtml(name || "there");
    const text = [
        `Hi ${name || "there"},`,
        "",
        "Thanks for creating a LedgerLoop account. Verify your email address to activate your account:",
        verificationUrl,
        "",
        "This link expires in 30 minutes and can only be used once.",
        "If you did not create this account, you can ignore this email."
    ].join("\n");

    const html = `<!doctype html>
<html><body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#18352d;">
  <div style="max-width:560px;margin:32px auto;padding:36px 32px;background:#ffffff;border:1px solid #e5ece8;border-radius:16px;">
    <div style="font-size:22px;font-weight:700;letter-spacing:-.5px;color:#176b55;margin-bottom:30px;">ledgerloop</div>
    <p style="color:#668078;font-size:12px;letter-spacing:1.5px;font-weight:700;">EMAIL VERIFICATION</p>
    <h1 style="font-size:26px;line-height:1.25;margin:10px 0 16px;">Verify your email address</h1>
    <p style="font-size:15px;line-height:1.6;color:#52675f;">Hi ${safeName}, thanks for joining LedgerLoop. Verify your email address to activate your account.</p>
    <p style="margin:28px 0;"><a href="${verificationUrl}" style="display:inline-block;padding:14px 22px;background:#176b55;color:#ffffff;text-decoration:none;border-radius:9px;font-weight:700;">Verify my email</a></p>
    <p style="font-size:13px;line-height:1.6;color:#72847d;">This one-time link expires in <strong>30 minutes</strong>. If the button does not work, copy this address into your browser:</p>
    <p style="font-size:12px;word-break:break-all;color:#176b55;">${verificationUrl}</p>
    <hr style="border:0;border-top:1px solid #edf1ee;margin:28px 0;" />
    <p style="font-size:12px;line-height:1.6;color:#8a9892;">If you did not create this account, you can safely ignore this email.</p>
  </div>
</body></html>`;

    return mailer.sendMail({
        from: getFromAddress(),
        to,
        subject: "Verify your LedgerLoop email address",
        text,
        html
    });
}


function createPasswordResetUrl(rawToken) {
    return `${getAppBaseUrl()}/reset-password#token=${encodeURIComponent(rawToken)}`;
}

async function sendPasswordResetEmail({ to, name, rawToken }) {
    const mailer = getTransporter();

    if (!mailer) {
        const error = new Error(
            "Email delivery is not configured. Set SMTP_USER and SMTP_PASS."
        );
        error.code = "EMAIL_NOT_CONFIGURED";
        throw error;
    }

    const resetUrl = createPasswordResetUrl(rawToken);
    const safeName = escapeHtml(name || "there");
    const safeUrl = escapeHtml(resetUrl);

    const text = [
        `Hi ${name || "there"},`,
        "",
        "We received a request to reset your LedgerLoop password.",
        "Click the link below to choose a new password:",
        resetUrl,
        "",
        "This link expires in 30 minutes and can only be used once.",
        "If you did not request a password reset, you can ignore this email."
    ].join("\n");

    const html = `<!doctype html>
<html>
<body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#18352d;">
  <div style="max-width:560px;margin:32px auto;padding:36px 32px;background:#ffffff;border:1px solid #e5ece8;border-radius:16px;">
    <div style="font-size:22px;font-weight:700;color:#176b55;margin-bottom:30px;">ledgerloop</div>

    <p style="color:#668078;font-size:12px;letter-spacing:1.5px;font-weight:700;">
      ACCOUNT SECURITY
    </p>

    <h1 style="font-size:26px;line-height:1.25;margin:10px 0 16px;">
      Reset your password
    </h1>

    <p style="font-size:15px;line-height:1.6;color:#52675f;">
      Hi ${safeName}, we received a request to reset your LedgerLoop password.
    </p>

    <p style="margin:28px 0;">
      <a href="${safeUrl}"
         style="display:inline-block;padding:14px 22px;background:#176b55;color:#ffffff;text-decoration:none;border-radius:9px;font-weight:700;">
        Reset my password
      </a>
    </p>

    <p style="font-size:13px;line-height:1.6;color:#72847d;">
      This secure, one-time link expires in <strong>30 minutes</strong>.
      If the button does not work, copy this address into your browser:
    </p>

    <p style="font-size:12px;word-break:break-all;color:#176b55;">
      ${safeUrl}
    </p>

    <hr style="border:0;border-top:1px solid #edf1ee;margin:28px 0;" />

    <p style="font-size:12px;line-height:1.6;color:#8a9892;">
      If you did not request this password reset, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`;

    return mailer.sendMail({
        from: getFromAddress(),
        to,
        subject: "Reset your LedgerLoop password",
        text,
        html
    });
}



async function sendGroupInvitationEmail({ to, recipientName, inviterName, groupName, inviteUrl, expiresAt }) {
    const mailer = getTransporter();
    if (!mailer) {
        const error = new Error("Email delivery is not configured. Set SMTP_USER and SMTP_PASS.");
        error.code = "EMAIL_NOT_CONFIGURED";
        throw error;
    }

    const safeRecipient = escapeHtml(recipientName || "there");
    const safeInviter = escapeHtml(inviterName || "A LedgerLoop member");
    const safeGroup = escapeHtml(groupName || "a group");
    const expiryText = expiresAt ? new Date(expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "in 7 days";
    const text = [
        `Hi ${recipientName || "there"},`,
        "",
        `${inviterName || "A LedgerLoop member"} invited you to join ${groupName || "a group"} on LedgerLoop.`,
        "Open the secure invitation link to review and accept or decline the invitation:",
        inviteUrl,
        "",
        `This invitation expires ${expiryText}.`,
        "If you were not expecting this invitation, you can ignore this email."
    ].join("\n");
    const html = `<!doctype html><html><body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#18352d;">
      <div style="max-width:560px;margin:32px auto;padding:36px 32px;background:#fff;border:1px solid #e5ece8;border-radius:16px;">
        <div style="font-size:22px;font-weight:700;color:#176b55;margin-bottom:28px;">ledgerloop</div>
        <p style="color:#668078;font-size:12px;letter-spacing:1.5px;font-weight:700;">GROUP INVITATION</p>
        <h1 style="font-size:25px;line-height:1.25;margin:10px 0 16px;">You’ve been invited to a group</h1>
        <p style="font-size:15px;line-height:1.6;color:#52675f;">Hi ${safeRecipient}, <strong>${safeInviter}</strong> invited you to join <strong>${safeGroup}</strong> on LedgerLoop.</p>
        <p style="margin:28px 0;"><a href="${inviteUrl}" style="display:inline-block;padding:14px 22px;background:#176b55;color:#fff;text-decoration:none;border-radius:9px;font-weight:700;">View invitation</a></p>
        <p style="font-size:13px;line-height:1.6;color:#72847d;">This secure invitation expires ${escapeHtml(expiryText)}. You can accept or decline after signing in.</p>
        <p style="font-size:12px;word-break:break-all;color:#176b55;">${escapeHtml(inviteUrl)}</p>
        <hr style="border:0;border-top:1px solid #edf1ee;margin:28px 0;" />
        <p style="font-size:12px;line-height:1.6;color:#8a9892;">If you were not expecting this invitation, you can safely ignore this email.</p>
      </div></body></html>`;

    return mailer.sendMail({ from: getFromAddress(), to, subject: `${inviterName || "Someone"} invited you to ${groupName || "a LedgerLoop group"}`, text, html });
}

async function sendBudgetThresholdEmail({ to, name, category, month, threshold, spentPaise, limitPaise, budgetsUrl }) {
    const mailer = getTransporter();
    if (!mailer) {
        const error = new Error("Email delivery is not configured. Set SMTP_USER and SMTP_PASS.");
        error.code = "EMAIL_NOT_CONFIGURED";
        throw error;
    }
    const formatINR = (paise) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(paise || 0) / 100);
    const safeName = escapeHtml(name || "there");
    const safeCategory = escapeHtml(category || "your category");
    const used = formatINR(spentPaise);
    const limit = formatINR(limitPaise);
    const over = Math.max(0, Number(spentPaise || 0) - Number(limitPaise || 0));
    const stageLine = threshold >= 100
        ? `You have used 100% or more of your ${category} budget${over > 0 ? ` and are ${formatINR(over)} over the limit` : ""}.`
        : `You have passed the ${threshold}% mark of your ${category} budget.`;
    const subject = threshold >= 100
        ? `Budget reached: ${category}`
        : `${threshold}% of your ${category} budget used`;
    const text = [
        `Hi ${name || "there"},`, "", stageLine,
        `Personal split spending: ${used} of ${limit}.`,
        `Budget month: ${month} (India Standard Time).`, "", `View your budgets: ${budgetsUrl}`
    ].join("\n");
    const html = `<!doctype html><html><body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#18352d;">
      <div style="max-width:560px;margin:32px auto;padding:36px 32px;background:#fff;border:1px solid #e5ece8;border-radius:16px;">
        <div style="font-size:22px;font-weight:700;color:#176b55;margin-bottom:28px;">ledgerloop</div>
        <p style="color:#668078;font-size:12px;letter-spacing:1.5px;font-weight:700;">MONTHLY BUDGET ALERT</p>
        <h1 style="font-size:25px;line-height:1.25;margin:10px 0 16px;">${threshold >= 100 ? "Your budget is fully used" : `${threshold}% of your budget used`}</h1>
        <p style="font-size:15px;line-height:1.6;color:#52675f;">Hi ${safeName}, ${escapeHtml(stageLine)}</p>
        <div style="margin:22px 0;padding:18px;background:#f4f8f5;border-radius:12px;"><div style="font-weight:700;margin-bottom:8px;">${safeCategory}</div><div style="font-size:22px;font-weight:700;color:#176b55;">${escapeHtml(used)} <span style="font-size:13px;font-weight:400;color:#72847d;">of ${escapeHtml(limit)}</span></div><div style="height:7px;margin-top:12px;background:#dfe9e3;border-radius:8px;overflow:hidden;"><div style="height:7px;width:${Math.min(100, Number(threshold))}%;background:#4d967a;"></div></div></div>
        <p style="font-size:13px;line-height:1.6;color:#72847d;">This is based on your allocated share of active group and non-group expenses, not the full amount you paid.</p>
        <p style="margin:26px 0;"><a href="${budgetsUrl}" style="display:inline-block;padding:14px 22px;background:#176b55;color:#fff;text-decoration:none;border-radius:9px;font-weight:700;">View budgets</a></p>
      </div></body></html>`;
    return mailer.sendMail({ from: getFromAddress(), to, subject, text, html });
}

async function verifySmtpConnection() {
    const mailer = getTransporter();
    if (!mailer) {
        throw new Error("SMTP is not configured. Set SMTP_USER and SMTP_PASS in server/.env.");
    }
    if (typeof mailer.verify === "function") return mailer.verify();
    return true;
}

function setTransporterForTests(value) {
    testTransporter = value;
}

function resetTransporter() {
    if (transporter && typeof transporter.close === "function") transporter.close();
    transporter = null;
    testTransporter = null;
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
}

module.exports = {
    isEmailConfigured,
    sendVerificationEmail,
    sendPasswordResetEmail,
    sendGroupInvitationEmail,
    sendBudgetThresholdEmail,
    verifySmtpConnection,
    setTransporterForTests,
    resetTransporter,
    createVerificationUrl
};
