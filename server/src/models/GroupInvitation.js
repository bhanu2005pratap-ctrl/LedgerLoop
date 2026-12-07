const mongoose = require("mongoose");

const groupInvitationSchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true,
        index: true
    },
    email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true,
        maxlength: 254
    },
    inviteeUserId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
        index: true
    },
    invitedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    tokenHash: {
        type: String,
        required: true,
        select: false
    },
    status: {
        type: String,
        enum: ["pending", "accepted", "declined", "revoked", "expired"],
        default: "pending",
        required: true
    },
    expiresAt: {
        type: Date,
        required: true
    },
    acceptedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    acceptedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
    revokedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    revokedAt: { type: Date, default: null },
    resendCount: { type: Number, min: 0, default: 0 },
    emailStatus: { type: String, enum: ["not_sent", "sent", "failed"], default: "not_sent" },
    emailSentAt: { type: Date, default: null },
    emailLastError: { type: String, maxlength: 300, default: null }
}, { timestamps: true });

// One active pending invitation per email in a group.
groupInvitationSchema.index(
    { groupId: 1, email: 1 },
    { unique: true, partialFilterExpression: { status: "pending" } }
);
groupInvitationSchema.index({ tokenHash: 1 }, { unique: true });
groupInvitationSchema.index({ groupId: 1, createdAt: -1 });
groupInvitationSchema.index({ inviteeUserId: 1, status: 1, createdAt: -1 });
groupInvitationSchema.index({ email: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model("GroupInvitation", groupInvitationSchema);
