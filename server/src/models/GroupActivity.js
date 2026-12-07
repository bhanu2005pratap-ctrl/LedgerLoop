const mongoose = require("mongoose");

const GROUP_ACTIVITY_TYPES = [
    "group.created",
    "group.renamed",
    "member.invited",
    "member.invitation_resent",
    "member.invitation_revoked",
    "member.invitation_declined",
    "member.joined",
    "member.left",
    "member.removed",
    "ownership.transferred",
    "join_link.created",
    "join_link.revoked",
    "expense.created",
    "expense.corrected",
    "expense.reversed",
    "expense.deleted",
    "expense.category_changed",
    "settlement.recorded"
];

const groupActivitySchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true,
        immutable: true
    },
    type: {
        type: String,
        enum: GROUP_ACTIVITY_TYPES,
        required: true,
        immutable: true
    },
    actorId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
        immutable: true
    },
    actorName: {
        type: String,
        required: true,
        trim: true,
        maxlength: 100,
        immutable: true
    },
    entityType: {
        type: String,
        enum: ["group", "member", "invitation", "join_link", "expense", "settlement"],
        default: null,
        immutable: true
    },
    entityId: {
        type: mongoose.Schema.Types.ObjectId,
        default: null,
        immutable: true
    },
    // Only server-authored, privacy-safe snapshots are stored here. These are
    // display details, not accounting records or a replacement for the ledger.
    details: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
        immutable: true
    }
}, {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false
});

groupActivitySchema.index({ groupId: 1, createdAt: -1, _id: -1 });
groupActivitySchema.index({ groupId: 1, type: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.model("GroupActivity", groupActivitySchema);
module.exports.GROUP_ACTIVITY_TYPES = GROUP_ACTIVITY_TYPES;
