const mongoose = require("mongoose");

const directExpenseDeletionSchema = new mongoose.Schema({
    pairKey: { type: String, required: true },
    expenseId: { type: mongoose.Schema.Types.ObjectId, ref: "DirectExpense", required: true },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, trim: true, maxlength: 300, default: null },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true }
}, { timestamps: true });

directExpenseDeletionSchema.index({ pairKey: 1, idempotencyKey: 1 }, { unique: true, name: "uniq_direct_expense_deletion_idempotency" });
directExpenseDeletionSchema.index({ pairKey: 1, expenseId: 1 }, { unique: true, name: "uniq_direct_expense_deletion_per_expense" });

module.exports = mongoose.model("DirectExpenseDeletion", directExpenseDeletionSchema);
