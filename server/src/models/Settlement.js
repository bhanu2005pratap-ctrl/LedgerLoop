const mongoose = require("mongoose");

const settlementSchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true,
        index: true
    },
    fromMemberId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    toMemberId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    amountPaise: {
        type: Number,
        required: true,
        min: 1,
        validate: Number.isSafeInteger
    },
    recordedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    idempotencyKey: {
        type: String,
        required: true
    },
    requestHash: {
        type: String,
        required: true
    }
}, { timestamps: true });

settlementSchema.index({ groupId: 1, idempotencyKey: 1 }, { unique: true });
settlementSchema.index({ groupId: 1, createdAt: -1 });

module.exports = mongoose.model("Settlement", settlementSchema);
