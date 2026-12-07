const mongoose = require("mongoose");

const groupMemberSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    role: {
        type: String,
        enum: ["owner", "member"],
        default: "member"
    },
    joinedAt: {
        type: Date,
        default: Date.now
    },
    membershipStatus: {
        type: String,
        enum: ["active", "inactive"],
        default: "active"
    },
    removedAt: {
        type: Date,
        default: null
    },
    rejoinedAt: {
        type: Date,
        default: null
    }
}, { _id: false });

const groupSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true,
        minlength: 2,
        maxlength: 80
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    members: {
        type: [groupMemberSchema],
        validate: {
            validator(members) {
                const ids = members.map((member) => String(member.userId));
                return ids.length > 0 && new Set(ids).size === ids.length;
            },
            message: "A group must have unique members."
        }
    },
    // Incremented in every financial transaction to serialize writes per group.
    ledgerVersion: {
        type: Number,
        default: 0,
        min: 0
    }
}, { timestamps: true });

groupSchema.index({ "members.userId": 1, updatedAt: -1 });

module.exports = mongoose.model("Group", groupSchema);
