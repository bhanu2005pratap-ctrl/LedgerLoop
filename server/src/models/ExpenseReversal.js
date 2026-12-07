const mongoose = require("mongoose");

const expenseReversalSchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true
    },
    expenseId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Expense",
        required: true
    },
    reversedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    reason: {
        type: String,
        required: true,
        trim: true,
        minlength: 3,
        maxlength: 300
    },
    idempotencyKey: {
        type: String,
        required: true,
        minlength: 8,
        maxlength: 128
    },
    requestHash: {
        type: String,
        required: true
    },
    // Null for a pure reversal; populated for an atomic correction.
    replacementExpenseId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Expense",
        default: null
    }
}, { timestamps: true });

expenseReversalSchema.index(
    { groupId: 1, idempotencyKey: 1 },
    { unique: true }
);
expenseReversalSchema.index(
    { groupId: 1, expenseId: 1 },
    { unique: true }
);

module.exports = mongoose.model("ExpenseReversal", expenseReversalSchema);
