const mongoose = require("mongoose");

const directSettlementSchema = new mongoose.Schema({
    pairKey: { type: String, required: true, index: true },
    fromMemberId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    toMemberId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true }
}, { timestamps: true });

directSettlementSchema.index({ pairKey: 1, idempotencyKey: 1 }, { unique: true });
directSettlementSchema.index({ pairKey: 1, createdAt: -1 });

module.exports = mongoose.model("DirectSettlement", directSettlementSchema);
