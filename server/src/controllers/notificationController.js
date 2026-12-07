const mongoose = require("mongoose");
const Notification = require("../models/Notification");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const { retryFailedBudgetEmails } = require("../services/notificationService");

const listMyNotifications = asyncHandler(async (req, res) => {
    try {
        await retryFailedBudgetEmails(req.user._id);
    } catch (error) {
        console.error("Notification email retry failed:", error.message);
    }
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const [notifications, unreadCount] = await Promise.all([
        Notification.find({ userId: req.user._id }).select("-emailLastError")
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit)
            .lean(),
        Notification.countDocuments({ userId: req.user._id, readAt: null })
    ]);
    res.json({ success: true, data: { notifications, unreadCount } });
});

const markNotificationRead = asyncHandler(async (req, res) => {
    const { notificationId } = req.params;
    if (!mongoose.isValidObjectId(notificationId)) throw new ApiError(400, "Invalid notification ID.");
    const notification = await Notification.findOneAndUpdate(
        { _id: notificationId, userId: req.user._id, readAt: null },
        { $set: { readAt: new Date() } },
        { new: true }
    ).select("-emailLastError");
    if (!notification) {
        const exists = await Notification.exists({ _id: notificationId, userId: req.user._id });
        if (!exists) throw new ApiError(404, "Notification not found.");
        return res.json({ success: true, data: { alreadyRead: true } });
    }
    res.json({ success: true, data: { notification } });
});

const markAllNotificationsRead = asyncHandler(async (req, res) => {
    const result = await Notification.updateMany(
        { userId: req.user._id, readAt: null },
        { $set: { readAt: new Date() } }
    );
    res.json({ success: true, data: { modifiedCount: result.modifiedCount || 0 } });
});

module.exports = { listMyNotifications, markNotificationRead, markAllNotificationsRead };
