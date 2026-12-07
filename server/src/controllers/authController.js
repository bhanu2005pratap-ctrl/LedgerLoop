const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { z } = require("zod");
const User = require("../models/User");
const EmailVerificationToken = require("../models/EmailVerificationToken");
const PasswordResetToken = require("../models/PasswordResetToken");
const emailService = require("../services/emailService");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const parseWithSchema = require("../utils/validate");

const VERIFICATION_TTL_MS = 30 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const RESEND_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_VERIFICATION_EMAILS_PER_WINDOW = 5;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000;
const PASSWORD_RESET_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PASSWORD_RESET_EMAILS_PER_WINDOW = 5;

const returnToSchema = z.string().max(600).optional().nullable();
const registerSchema = z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().email().max(254),
    password: z.string().min(8).refine(
        (value) => Buffer.byteLength(value, "utf8") <= 72,
        "Password must be at most 72 bytes when encoded as UTF-8."
    ),
    returnToPath: returnToSchema
}).strict();

const loginSchema = z.object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).refine(
        (value) => Buffer.byteLength(value, "utf8") <= 72,
        "Password must be at most 72 bytes when encoded as UTF-8."
    )
}).strict();

const verifyEmailSchema = z.object({ token: z.string().min(20).max(200) }).strict();
const resendVerificationSchema = z.object({
    email: z.string().trim().email().max(254),
    returnToPath: returnToSchema
}).strict();
const forgotPasswordSchema = z.object({
    email: z.string().trim().email().max(254)
}).strict();
const resetPasswordSchema = z.object({
    token: z.string().min(20).max(200),
    newPassword: z.string().min(8).refine(
        (value) => Buffer.byteLength(value, "utf8") <= 72,
        "Password must be at most 72 bytes when encoded as UTF-8."
    )
}).strict();

function createAccessToken(user) {
    return jwt.sign(
        { sub: String(user._id), ver: Number(user.tokenVersion || 0) },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
    );
}

function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function safeReturnToPath(value) {
    if (typeof value !== "string" || value.length > 600) return "/dashboard";
    // Return destinations are restricted to LedgerLoop's invitation routes.
    // This prevents arbitrary external redirects through verification emails.
    if (/^\/(join|invite)\/[A-Za-z0-9_-]{8,200}$/.test(value)) return value;
    return "/dashboard";
}

async function createVerificationForUser(user, returnToPath) {
    const now = new Date();
    const rawToken = crypto.randomBytes(32).toString("base64url");

    await EmailVerificationToken.updateMany(
        { userId: user._id, status: "pending" },
        { $set: { status: "revoked" } }
    );

    await EmailVerificationToken.create({
        userId: user._id,
        email: user.email,
        tokenHash: hashToken(rawToken),
        status: "pending",
        expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MS),
        returnToPath: safeReturnToPath(returnToPath)
    });

    return rawToken;
}

function updateVerificationSendWindow(user, now) {
    const windowStart = user.emailVerificationWindowStartedAt;
    const windowExpired = !windowStart || now.getTime() - new Date(windowStart).getTime() >= RESEND_WINDOW_MS;
    if (windowExpired) {
        user.emailVerificationWindowStartedAt = now;
        user.emailVerificationEmailsSent = 0;
    }
    user.emailVerificationLastSentAt = now;
    user.emailVerificationEmailsSent = Number(user.emailVerificationEmailsSent || 0) + 1;
}

async function attemptSendVerification(user, rawToken) {
    try {
        await emailService.sendVerificationEmail({
            to: user.email,
            name: user.name,
            rawToken
        });
        return { emailSent: true };
    } catch (error) {
        // Do not log tokens, credentials, or message bodies.
        console.error("LedgerLoop verification email delivery failed:", error.code || error.message);
        const debugAllowed = process.env.NODE_ENV !== "production" &&
            String(process.env.EMAIL_DEV_SHOW_LINK).toLowerCase() === "true";
        return {
            emailSent: false,
            ...(debugAllowed ? { debugVerificationUrl: emailService.createVerificationUrl(rawToken) } : {})
        };
    }
}

const register = asyncHandler(async (req, res) => {
    const input = parseWithSchema(registerSchema, req.body);
    const normalizedEmail = input.email.toLowerCase();

    const existingUser = await User.findOne({ email: normalizedEmail }).select("_id");
    if (existingUser) {
        throw new ApiError(409, "An account with this email already exists. Sign in or request a verification email.");
    }

    const passwordHash = await bcrypt.hash(input.password, 12);
    let user;

    try {
        user = await User.create({
            name: input.name,
            email: normalizedEmail,
            passwordHash,
            emailVerified: false,
            emailVerifiedAt: null
        });
    } catch (error) {
        if (error.code === 11000) {
            throw new ApiError(409, "An account with this email already exists. Sign in or request a verification email.");
        }
        throw error;
    }

    const rawToken = await createVerificationForUser(user, input.returnToPath);
    const now = new Date();
    updateVerificationSendWindow(user, now);
    await user.save();
    const delivery = await attemptSendVerification(user, rawToken);

    res.status(201).json({
        success: true,
        data: {
            email: user.email,
            verificationRequired: true,
            ...delivery,
            message: delivery.emailSent
                ? "Account created. Check your inbox to verify your email address."
                : "Account created, but the verification email could not be sent. Check the server SMTP configuration and request a new email."
        }
    });
});

const login = asyncHandler(async (req, res) => {
    const input = parseWithSchema(loginSchema, req.body);
    const user = await User.findOne({ email: input.email.toLowerCase() })
        .select("+passwordHash");

    const passwordMatches = user
        ? await bcrypt.compare(input.password, user.passwordHash)
        : false;

    if (!user || !passwordMatches) {
        throw new ApiError(401, "Invalid email or password.");
    }

    if (user.emailVerified !== true) {
        throw new ApiError(403, "Please verify your email address before signing in.", {
            code: "EMAIL_NOT_VERIFIED",
            email: user.email
        });
    }

    res.json({
        success: true,
        data: {
            user: user.toJSON(),
            token: createAccessToken(user)
        }
    });
});

const verifyEmail = asyncHandler(async (req, res) => {
    const { token } = parseWithSchema(verifyEmailSchema, req.body);
    const tokenHash = hashToken(token);
    const now = new Date();

    const candidate = await EmailVerificationToken.findOne({ tokenHash });
    if (!candidate) throw new ApiError(400, "This verification link is invalid or has already been replaced.");
    if (candidate.status === "consumed") throw new ApiError(409, "This email address has already been verified.");
    if (candidate.status !== "pending") throw new ApiError(400, "This verification link is no longer active. Request a new one.");
    if (candidate.expiresAt <= now) {
        candidate.status = "expired";
        await candidate.save();
        throw new ApiError(410, "This verification link has expired. Request a new verification email.");
    }

    const session = await mongoose.startSession();
    let verifiedUser;
    let returnToPath = "/dashboard";
    try {
        await session.withTransaction(async () => {
            const verification = await EmailVerificationToken.findOneAndUpdate(
                { _id: candidate._id, status: "pending", expiresAt: { $gt: now } },
                { $set: { status: "consumed", consumedAt: now } },
                { new: true, session }
            );
            if (!verification) throw new ApiError(409, "This verification link has already been used or replaced.");

            const user = await User.findById(verification.userId).session(session);
            if (!user) throw new ApiError(404, "The account for this verification link no longer exists.");
            if (String(user.email).toLowerCase() !== verification.email) {
                throw new ApiError(409, "The account email has changed. Request a new verification email.");
            }

            user.emailVerified = true;
            user.emailVerifiedAt = now;
            await user.save({ session });
            verifiedUser = user;
            returnToPath = safeReturnToPath(verification.returnToPath);
        });
    } finally {
        await session.endSession();
    }

    res.json({
        success: true,
        data: {
            user: verifiedUser.toJSON(),
            token: createAccessToken(verifiedUser),
            returnToPath
        }
    });
});

const resendVerification = asyncHandler(async (req, res) => {
    const input = parseWithSchema(resendVerificationSchema, req.body);
    const email = input.email.toLowerCase();
    const genericResponse = {
        success: true,
        message: "If an unverified account exists for this address, a verification email will be sent."
    };

    const user = await User.findOne({ email }).select(
        "+emailVerificationLastSentAt +emailVerificationWindowStartedAt +emailVerificationEmailsSent"
    );
    if (!user || user.emailVerified === true) return res.status(202).json(genericResponse);

    const now = new Date();
    if (user.emailVerificationLastSentAt &&
        now.getTime() - new Date(user.emailVerificationLastSentAt).getTime() < RESEND_COOLDOWN_MS) {
        return res.status(202).json(genericResponse);
    }

    const currentWindow = user.emailVerificationWindowStartedAt
        ? new Date(user.emailVerificationWindowStartedAt)
        : null;
    const windowExpired = !currentWindow || now.getTime() - currentWindow.getTime() >= RESEND_WINDOW_MS;
    const sentCount = windowExpired ? 0 : Number(user.emailVerificationEmailsSent || 0);
    if (sentCount >= MAX_VERIFICATION_EMAILS_PER_WINDOW) {
        return res.status(202).json(genericResponse);
    }

    const rawToken = await createVerificationForUser(user, input.returnToPath);
    updateVerificationSendWindow(user, now);
    await user.save();
    const delivery = await attemptSendVerification(user, rawToken);

    const response = { ...genericResponse };
    const debugAllowed = process.env.NODE_ENV !== "production" &&
        String(process.env.EMAIL_DEV_SHOW_LINK).toLowerCase() === "true";
    if (debugAllowed && delivery.debugVerificationUrl) {
        response.data = { debugVerificationUrl: delivery.debugVerificationUrl };
    }
    res.status(202).json(response);
});

const PASSWORD_RESET_GENERIC_RESPONSE = {
    success: true,
    message: "If a verified LedgerLoop account exists for that email, a password reset link will be sent."
};

function createPasswordResetToken() {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    return { rawToken, tokenHash: hashToken(rawToken) };
}

async function attemptSendPasswordReset(user, rawToken) {
    try {
        await emailService.sendPasswordResetEmail({
            to: user.email,
            name: user.name,
            rawToken
        });
        return true;
    } catch (error) {
        // Never log reset tokens, passwords, SMTP credentials, or email bodies.
        console.error("LedgerLoop password reset email delivery failed:", error.code || error.message);
        return false;
    }
}

const forgotPassword = asyncHandler(async (req, res) => {
    const input = parseWithSchema(forgotPasswordSchema, req.body);
    const email = input.email.toLowerCase();

    // Always return the same response. Do not reveal whether an account exists
    // or whether its email has been verified.
    const user = await User.findOne({ email, emailVerified: true });
    if (!user) return res.status(202).json(PASSWORD_RESET_GENERIC_RESPONSE);

    const now = new Date();
    const lastToken = await PasswordResetToken.findOne({ userId: user._id })
        .sort({ createdAt: -1 })
        .select("createdAt");

    if (lastToken && now.getTime() - new Date(lastToken.createdAt).getTime() < PASSWORD_RESET_COOLDOWN_MS) {
        return res.status(202).json(PASSWORD_RESET_GENERIC_RESPONSE);
    }

    const windowStart = new Date(now.getTime() - PASSWORD_RESET_WINDOW_MS);
    const sentInWindow = await PasswordResetToken.countDocuments({
        userId: user._id,
        createdAt: { $gte: windowStart }
    });
    if (sentInWindow >= MAX_PASSWORD_RESET_EMAILS_PER_WINDOW) {
        return res.status(202).json(PASSWORD_RESET_GENERIC_RESPONSE);
    }

    const { rawToken, tokenHash } = createPasswordResetToken();

    try {
        await PasswordResetToken.updateMany(
            { userId: user._id, status: "pending" },
            { $set: { status: "revoked" } }
        );
        await PasswordResetToken.create({
            userId: user._id,
            email: user.email,
            tokenHash,
            status: "pending",
            expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS)
        });
    } catch (error) {
        if (error.code === 11000) {
            // A concurrent reset request already created the pending token.
            return res.status(202).json(PASSWORD_RESET_GENERIC_RESPONSE);
        }
        throw error;
    }

    const emailSent = await attemptSendPasswordReset(user, rawToken);
    if (!emailSent) {
        await PasswordResetToken.updateOne(
            { tokenHash, status: "pending" },
            { $set: { status: "revoked" } }
        );
    }

    // Same public response regardless of account existence or delivery status.
    return res.status(202).json(PASSWORD_RESET_GENERIC_RESPONSE);
});

const resetPassword = asyncHandler(async (req, res) => {
    const input = parseWithSchema(resetPasswordSchema, req.body);
    const tokenHash = hashToken(input.token);
    const now = new Date();

    const candidate = await PasswordResetToken.findOne({ tokenHash });
    if (!candidate) {
        throw new ApiError(400, "This password reset link is invalid or has already been replaced.");
    }
    if (candidate.status !== "pending") {
        throw new ApiError(400, "This password reset link is no longer active. Request a new one.");
    }
    if (candidate.expiresAt <= now) {
        await PasswordResetToken.updateOne(
            { _id: candidate._id, status: "pending" },
            { $set: { status: "expired" } }
        );
        throw new ApiError(410, "This password reset link has expired. Request a new one.");
    }

    const passwordHash = await bcrypt.hash(input.newPassword, 12);
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            const consumed = await PasswordResetToken.findOneAndUpdate(
                {
                    _id: candidate._id,
                    status: "pending",
                    expiresAt: { $gt: now }
                },
                { $set: { status: "consumed", consumedAt: now } },
                { new: true, session }
            );

            if (!consumed) {
                throw new ApiError(409, "This password reset link has already been used or replaced.");
            }

            const updatedUser = await User.findOneAndUpdate(
                { _id: consumed.userId, email: consumed.email, emailVerified: true },
                {
                    $set: { passwordHash },
                    $inc: { tokenVersion: 1 }
                },
                { new: true, session }
            );

            if (!updatedUser) {
                throw new ApiError(404, "The account for this password reset link is no longer available.");
            }

            // Revoke any other outstanding reset links for this account.
            await PasswordResetToken.updateMany(
                {
                    userId: consumed.userId,
                    status: "pending",
                    _id: { $ne: consumed._id }
                },
                { $set: { status: "revoked" } },
                { session }
            );
        });
    } finally {
        await session.endSession();
    }

    res.json({
        success: true,
        message: "Your password has been reset. Sign in with your new password."
    });
});

const getMe = asyncHandler(async (req, res) => {
    res.json({ success: true, data: { user: req.user.toJSON() } });
});

module.exports = { register, login, verifyEmail, resendVerification, forgotPassword, resetPassword, getMe };
