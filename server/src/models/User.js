const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true,
        minlength: 2,
        maxlength: 80
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        maxlength: 254
    },
    passwordHash: {
        type: String,
        required: true,
        select: false
    },
    role: {
        type: String,
        enum: ["user", "admin"],
        default: "user",
        index: true
    },
    emailVerified: {
        type: Boolean,
        default: false,
        index: true
    },
    emailVerifiedAt: {
        type: Date,
        default: null
    },
    // Incremented after password reset to invalidate every previously issued JWT.
    tokenVersion: {
        type: Number,
        default: 0,
        min: 0
    },
    emailVerificationLastSentAt: {
        type: Date,
        default: null,
        select: false
    },
    emailVerificationWindowStartedAt: {
        type: Date,
        default: null,
        select: false
    },
    emailVerificationEmailsSent: {
        type: Number,
        default: 0,
        min: 0,
        select: false
    }
}, { timestamps: true });

userSchema.set("toJSON", {
    transform(_doc, ret) {
        delete ret.passwordHash;
        delete ret.emailVerificationLastSentAt;
        delete ret.emailVerificationWindowStartedAt;
        delete ret.emailVerificationEmailsSent;
        delete ret.tokenVersion;
        delete ret.__v;
        return ret;
    }
});

module.exports = mongoose.model("User", userSchema);
