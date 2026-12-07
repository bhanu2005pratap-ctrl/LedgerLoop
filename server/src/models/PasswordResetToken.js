const mongoose = require("mongoose");

const passwordResetTokenSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true,
        maxlength: 254
    },
    tokenHash: {
        type: String,
        required: true,
        select: false
    },
    status: {
        type: String,
        enum: ["pending", "consumed", "revoked", "expired"],
        default: "pending",
        required: true
    },
    expiresAt: {
        type: Date,
        required: true
    },
    consumedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

passwordResetTokenSchema.index(
    { tokenHash: 1 },
    { unique: true, name: "uniq_password_reset_token_hash" }
);
passwordResetTokenSchema.index(
    { userId: 1 },
    {
        unique: true,
        partialFilterExpression: { status: "pending" },
        name: "uniq_pending_password_reset_per_user"
    }
);
passwordResetTokenSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("PasswordResetToken", passwordResetTokenSchema);
