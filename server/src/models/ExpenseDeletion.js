const mongoose = require("mongoose");

const expenseDeletionSchema = new mongoose.Schema({
    groupId: { type: mongoose.Schema.Types.ObjectId, ref: "Group", required: true },
    expenseId: { type: mongoose.Schema.Types.ObjectId, ref: "Expense", required: true },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, trim: true, maxlength: 300, default: null },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true }
}, { timestamps: true });

expenseDeletionSchema.index(
    { groupId: 1, idempotencyKey: 1 },
    { unique: true, name: "uniq_expense_deletion_idempotency" }
);
expenseDeletionSchema.index(
    { groupId: 1, expenseId: 1 },
    { unique: true, name: "uniq_expense_deletion_per_expense" }
);

module.exports = mongoose.model("ExpenseDeletion", expenseDeletionSchema);
