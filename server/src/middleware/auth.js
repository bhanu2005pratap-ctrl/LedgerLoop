const jwt = require("jsonwebtoken");
const User = require("../models/User");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");

const requireAuth = asyncHandler(async (req, _res, next) => {
    const authorization = req.headers.authorization || "";
    const [scheme, token] = authorization.split(" ");

    if (scheme !== "Bearer" || !token) {
        throw new ApiError(401, "Authentication required.");
    }

    let payload;
    try {
        payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (_error) {
        throw new ApiError(401, "Invalid or expired access token.");
    }

    const user = await User.findById(payload.sub);
    if (!user) {
        throw new ApiError(401, "The account for this token no longer exists.");
    }

    // Tokens issued before a password reset are rejected after tokenVersion changes.
    const currentVersion = Number(user.tokenVersion || 0);
    const tokenVersion = Number(payload.ver ?? 0);
    if (tokenVersion !== currentVersion) {
        throw new ApiError(401, "Your session has expired. Sign in again.");
    }

    if (user.emailVerified !== true) {
        throw new ApiError(403, "Verify your email address before using LedgerLoop.", {
            code: "EMAIL_NOT_VERIFIED",
            email: user.email
        });
    }

    req.user = user;
    next();
});

module.exports = requireAuth;
