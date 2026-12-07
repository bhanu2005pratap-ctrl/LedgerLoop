const mongoose = require("mongoose");

const directExpenseReversalSchema = new mongoose.Schema({
    pairKey: { type: String, required: true },
    expenseId: { type: mongoose.Schema.Types.ObjectId, ref: "DirectExpense", required: true },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, required: true, trim: true, minlength: 3, maxlength: 300 },
    idempotencyKey: { type: String, required: true, minlength: 8, maxlength: 128 },
    requestHash: { type: String, required: true },
    replacementExpenseId: { type: mongoose.Schema.Types.ObjectId, ref: "DirectExpense", default: null }
}, { timestamps: true });

directExpenseReversalSchema.index({ pairKey: 1, idempotencyKey: 1 }, { unique: true });
directExpenseReversalSchema.index({ pairKey: 1, expenseId: 1 }, { unique: true });

module.exports = mongoose.model("DirectExpenseReversal", directExpenseReversalSchema);
