const mongoose = require("mongoose");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");

const budgetSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    // Calendar month in Asia/Kolkata, stored as YYYY-MM.
    month: {
        type: String,
        required: true,
        match: /^\d{4}-(0[1-9]|1[0-2])$/
    },
    category: {
        type: String,
        enum: EXPENSE_CATEGORIES,
        required: true
    },
    // Integer paise only. This is a personal limit, not a group limit.
    limitPaise: {
        type: Number,
        required: true,
        min: 1,
        validate: Number.isSafeInteger
    }
}, { timestamps: true });

budgetSchema.index(
    { userId: 1, month: 1, category: 1 },
    { unique: true, name: "uniq_personal_monthly_category_budget" }
);

module.exports = mongoose.model("Budget", budgetSchema);
