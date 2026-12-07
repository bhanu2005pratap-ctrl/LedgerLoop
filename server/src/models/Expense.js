const mongoose = require("mongoose");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");

const expenseSplitSchema = new mongoose.Schema({
    memberId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    amountPaise: {
        type: Number,
        required: true,
        min: 0,
        validate: Number.isSafeInteger
    }
}, { _id: false });

const expenseSchema = new mongoose.Schema({
    
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true,
        index: true
    },
    description: {
        type: String,
        required: true,
        trim: true,
        minlength: 2,
        maxlength: 160
    },
    totalPaise: {
        type: Number,
        required: true,
        min: 1,
        validate: Number.isSafeInteger
    },
    paidBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    splitType: {
        type: String,
        enum: ["equal", "percentage", "custom"],
        required: true
    },
    // Classification is informational only; it never changes split or ledger amounts.
    category: {
        type: String,
        enum: EXPENSE_CATEGORIES,
        default: "uncategorized",
        index: true
    },
    categoryUpdatedAt: {
        type: Date,
        default: null
    },
    categoryUpdatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    splits: {
        type: [expenseSplitSchema],
        required: true
    },
    createdBy: {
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
    },
    status: {
    type: String,
    enum: ["active", "reversed", "deleted"],
    default: "active"
},

reversedAt: {
    type: Date,
    default: null
},

reversedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    default: null
},

reversalReason: {
        type: String,
        trim: true,
        maxlength: 300,
        default: null
    },
    deletedAt: {
        type: Date,
        default: null
    },
    deletedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
    },
    deletionReason: {
        type: String,
        trim: true,
        maxlength: 300,
        default: null
    },
    // Set on an original expense when it is replaced by a correction.
    reversedByExpense: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Expense",
        default: null
    },
    // Set on the replacement expense created by a correction.
    correctsExpense: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Expense",
        default: null
    }
}, { timestamps: true });

expenseSchema.index({ groupId: 1, idempotencyKey: 1 }, { unique: true });
expenseSchema.index({ groupId: 1, createdAt: -1 });
expenseSchema.index({ groupId: 1, status: 1, createdAt: -1 });
expenseSchema.index({ groupId: 1, paidBy: 1, createdAt: -1 });
expenseSchema.index({ groupId: 1, category: 1, createdAt: -1 });
expenseSchema.index({ groupId: 1, totalPaise: -1, createdAt: -1 });
expenseSchema.index({ groupId: 1, "splits.memberId": 1, createdAt: -1 });

module.exports = mongoose.model("Expense", expenseSchema);
