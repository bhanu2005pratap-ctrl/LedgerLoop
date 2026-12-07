const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    type: {
        type: String,
        enum: ["group_invitation", "budget_threshold"],
        required: true
    },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    message: { type: String, required: true, trim: true, maxlength: 600 },
    actionUrl: { type: String, default: null, maxlength: 500 },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    dedupeKey: { type: String, required: true, unique: true, maxlength: 220 },
    readAt: { type: Date, default: null },
    emailStatus: {
        type: String,
        enum: ["not_requested", "pending", "sent", "failed"],
        default: "not_requested"
    },
    emailAttempts: { type: Number, min: 0, default: 0 },
    emailSentAt: { type: Date, default: null },
    emailLastAttemptAt: { type: Date, default: null },
    emailLastError: { type: String, default: null, maxlength: 300 }
}, { timestamps: true });

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });

module.exports = mongoose.model("Notification", notificationSchema);
