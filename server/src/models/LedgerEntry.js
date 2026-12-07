const mongoose = require("mongoose");

const ledgerEntrySchema = new mongoose.Schema({
    groupId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Group",
        required: true
    },
    referenceType: {
        type: String,
        enum: ["expense", "settlement", "expense_reversal", "expense_deletion"],
        required: true
    },
    referenceId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    memberId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    // Positive = member is owed money. Negative = member owes money.
    deltaPaise: {
        type: Number,
        required: true,
        validate: Number.isSafeInteger
    }
}, { timestamps: true, versionKey: false });

ledgerEntrySchema.index(
    { groupId: 1, referenceType: 1, referenceId: 1, memberId: 1 },
    { unique: true }
);
ledgerEntrySchema.index({ groupId: 1, memberId: 1 });

// Deliberately expose no update/delete API for ledger entries.
module.exports = mongoose.model("LedgerEntry", ledgerEntrySchema);
