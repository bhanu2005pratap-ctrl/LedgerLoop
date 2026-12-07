const mongoose = require("mongoose");

const acceptedUserSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    acceptedAt: {
        type: Date,
        default: Date.now
    }
}, { _id: false });

const groupJoinLinkSchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true
    },
    createdBy: {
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
        enum: ["active", "revoked", "expired", "exhausted"],
        default: "active",
        required: true
    },
    expiresAt: {
        type: Date,
        required: true
    },
    maxUses: {
        type: Number,
        min: 1,
        max: 50,
        default: 50
    },
    usesCount: {
        type: Number,
        min: 0,
        default: 0
    },
    acceptedUsers: {
        type: [acceptedUserSchema],
        default: []
    },
    revokedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    revokedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

// A group has at most one currently active share link. Creating a fresh
// link rotates (revokes) the previous one.
groupJoinLinkSchema.index(
    { groupId: 1 },
    { unique: true, partialFilterExpression: { status: "active" } }
);
groupJoinLinkSchema.index({ tokenHash: 1 }, { unique: true });
groupJoinLinkSchema.index({ groupId: 1, createdAt: -1 });

groupJoinLinkSchema.methods.toPublicObject = function toPublicObject() {
    const value = this.toObject();
    delete value.tokenHash;
    return value;
};

module.exports = mongoose.model("GroupJoinLink", groupJoinLinkSchema);
