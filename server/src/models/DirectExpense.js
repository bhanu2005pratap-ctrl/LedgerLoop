const mongoose = require("mongoose");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");

const directSplitSchema = new mongoose.Schema({
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    amountPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger }
}, { _id: false });

const directExpenseSchema = new mongoose.Schema({
    pairKey: { type: String, required: true, index: true },
    participants: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }],
        required: true,
        validate: {
            validator: (value) => Array.isArray(value) && value.length >= 2 && value.length <= 20 &&
                new Set(value.map(String)).size === value.length,
            message: "A non-group expense must involve 2 to 20 different users."
        }
    },
    description: { type: String, required: true, trim: true, minlength: 2, maxlength: 160 },
    totalPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    splitType: { type: String, enum: ["equal", "percentage", "custom"], required: true },
    category: { type: String, enum: EXPENSE_CATEGORIES, default: "uncategorized", index: true },
    categoryUpdatedAt: { type: Date, default: null },
    categoryUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    splits: { type: [directSplitSchema], required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true },
    status: { type: String, enum: ["active", "reversed", "deleted"], default: "active" },
    reversedAt: { type: Date, default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reversalReason: { type: String, trim: true, maxlength: 300, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    deletionReason: { type: String, trim: true, maxlength: 300, default: null },
    reversedByExpense: { type: mongoose.Schema.Types.ObjectId, ref: "DirectExpense", default: null },
    correctsExpense: { type: mongoose.Schema.Types.ObjectId, ref: "DirectExpense", default: null }
}, { timestamps: true });

directExpenseSchema.index({ pairKey: 1, idempotencyKey: 1 }, { unique: true });
directExpenseSchema.index({ pairKey: 1, createdAt: -1 });
directExpenseSchema.index({ pairKey: 1, status: 1, createdAt: -1 });
directExpenseSchema.index({ pairKey: 1, paidBy: 1, createdAt: -1 });
directExpenseSchema.index({ pairKey: 1, category: 1, createdAt: -1 });
directExpenseSchema.index({ pairKey: 1, totalPaise: -1, createdAt: -1 });
directExpenseSchema.index({ pairKey: 1, "splits.memberId": 1, createdAt: -1 });
directExpenseSchema.index({ participants: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model("DirectExpense", directExpenseSchema);
