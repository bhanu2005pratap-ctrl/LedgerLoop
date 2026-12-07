const mongoose = require("mongoose");

const directPairSchema = new mongoose.Schema({
    // Stable key generated from the complete sorted participant ID set.
    _id: { type: String },
    userIds: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }],
        required: true,
        validate: {
            validator: (value) => Array.isArray(value) && value.length >= 2 && value.length <= 20 &&
                new Set(value.map(String)).size === value.length,
            message: "A non-group ledger must contain 2 to 20 different users."
        }
    },
    ledgerVersion: { type: Number, default: 0, min: 0 },
    lastActivityAt: { type: Date, default: Date.now }
}, { timestamps: true, versionKey: false });

directPairSchema.index({ userIds: 1, lastActivityAt: -1 });

module.exports = mongoose.model("DirectPair", directPairSchema);
