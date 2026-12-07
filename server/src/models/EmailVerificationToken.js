const mongoose = require("mongoose");

const emailVerificationTokenSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true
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
    },
    returnToPath: {
        type: String,
        default: "/dashboard",
        maxlength: 600
    }
}, { timestamps: true });

emailVerificationTokenSchema.index({ tokenHash: 1 }, { unique: true });
emailVerificationTokenSchema.index(
    { userId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            status: "pending"
        },
        name: "uniq_pending_email_verification_per_user"
    }
);
emailVerificationTokenSchema.index({ email: 1, createdAt: -1 });

module.exports = mongoose.model("EmailVerificationToken", emailVerificationTokenSchema);
