const mongoose = require("mongoose");

const directLedgerEntrySchema = new mongoose.Schema({
    pairKey: { type: String, required: true },
    referenceType: {
        type: String,
        enum: ["expense", "settlement", "expense_reversal", "expense_deletion"],
        required: true
    },
    referenceId: { type: mongoose.Schema.Types.ObjectId, required: true },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    // Positive = member is owed money; negative = member owes money.
    deltaPaise: { type: Number, required: true, validate: Number.isSafeInteger }
}, { timestamps: true, versionKey: false });

directLedgerEntrySchema.index(
    { pairKey: 1, referenceType: 1, referenceId: 1, memberId: 1 },
    { unique: true }
);
directLedgerEntrySchema.index({ pairKey: 1, memberId: 1 });

module.exports = mongoose.model("DirectLedgerEntry", directLedgerEntrySchema);
