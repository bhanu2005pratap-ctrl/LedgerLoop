const mongoose = require("mongoose");
const Notification = require("../models/Notification");
const User = require("../models/User");
const emailService = require("./emailService");

function appUrl(path) {
    const base = String(process.env.APP_BASE_URL || process.env.CLIENT_ORIGIN || "http://localhost:5173")
        .split(",")[0].trim().replace(/\/$/, "");
    return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function categoryLabel(value) {
    const labels = {
        food: "Food & dining",
        grocery: "Grocery",
        travel: "Travel",
        transport: "Transport",
        shopping: "Shopping",
        accommodation: "Accommodation",
        entertainment: "Entertainment",
        utilities: "Utilities",
        healthcare: "Healthcare",
        other: "Other",
        uncategorized: "Uncategorized"
    };
    const key = String(value || "uncategorized").toLowerCase();
    return labels[key] || key.split(/[_-]/g)
        .map((part) => part ? part[0].toUpperCase() + part.slice(1) : part)
        .join(" ");
}

async function createOrRefreshInvitationNotification({
    userId,
    invitationId,
    groupId,
    groupName,
    inviterName,
    emailStatus = "not_requested",
    refresh = false
}) {
    const id = String(invitationId);
    const dedupeKey = `group-invitation:${id}`;
    const title = `${inviterName || "A group member"} invited you to ${groupName || "a group"}`;
    const message = `You have a pending invitation to join ${groupName || "this group"}. Review it in your Invitations inbox.`;
    const base = {
        userId: new mongoose.Types.ObjectId(String(userId)),
        type: "group_invitation",
        title,
        message,
        actionUrl: "/invitations",
        metadata: { invitationId: id, groupId: String(groupId), groupName: groupName || "Group" },
        dedupeKey,
        emailStatus
    };

    if (refresh) {
        return Notification.findOneAndUpdate(
            { dedupeKey },
            { $set: { ...base, readAt: null } },
            { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
        );
    }

    try {
        return await Notification.findOneAndUpdate(
            { dedupeKey },
            { $setOnInsert: { ...base, readAt: null } },
            { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
        );
    } catch (error) {
        if (error.code !== 11000) throw error;
        return Notification.findOne({ dedupeKey });
    }
}

async function sendInvitationEmail({ to, recipientName, inviterName, groupName, inviteUrl, expiresAt }) {
    return emailService.sendGroupInvitationEmail({ to, recipientName, inviterName, groupName, inviteUrl, expiresAt });
}

async function sendBudgetThresholdEmailForNotification(notification, user) {
    const meta = notification.metadata || {};
    return emailService.sendBudgetThresholdEmail({
        to: user.email,
        name: user.name,
        category: categoryLabel(meta.category),
        month: meta.month,
        threshold: meta.threshold,
        spentPaise: meta.spentPaise,
        limitPaise: meta.limitPaise,
        budgetsUrl: appUrl(`/budgets?month=${encodeURIComponent(meta.month || "")}`)
    });
}

async function createBudgetThresholdNotification({ userId, budget, spentPaise, threshold }) {
    const category = categoryLabel(budget.category);
    const limitPaise = Number(budget.limitPaise);
    const used = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(spentPaise / 100);
    const limit = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(limitPaise / 100);
    const overPaise = Math.max(0, spentPaise - limitPaise);
    const overText = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(overPaise / 100);

    let title;
    let message;
    if (threshold === 50) {
        title = `${category} budget: halfway there`;
        message = `You have reached at least 50% of your ${category} budget (${used} of ${limit}) for ${budget.month}.`;
    } else if (threshold === 90) {
        title = `Heads up: ${category} budget is almost used`;
        message = `You have reached at least 90% of your ${category} budget (${used} of ${limit}) for ${budget.month}. Only a little room remains.`;
    } else {
        title = `${category} budget fully used`;
        message = spentPaise > limitPaise
            ? `You have used your ${category} budget for ${budget.month} and are ${overText} over the limit (${used} spent against ${limit}).`
            : `You have reached 100% of your ${category} budget for ${budget.month} (${used} of ${limit}).`;
    }

    // A higher stage already sent this month supersedes any later lower-stage
    // crossing caused by a correction/reversal followed by new spending.
    const higherStageAlreadySent = await Notification.exists({
        userId,
        type: "budget_threshold",
        "metadata.month": budget.month,
        "metadata.category": budget.category,
        "metadata.threshold": { $gt: threshold }
    });
    if (higherStageAlreadySent) return null;

    const dedupeKey = `budget:${String(userId)}:${budget.month}:${budget.category}:${threshold}`;
    let notification;
    try {
        notification = await Notification.create({
            userId,
            type: "budget_threshold",
            title,
            message,
            actionUrl: `/budgets?month=${encodeURIComponent(budget.month)}`,
            metadata: {
                category: budget.category,
                month: budget.month,
                threshold,
                spentPaise,
                limitPaise
            },
            dedupeKey,
            emailStatus: "pending",
            emailAttempts: 1,
            emailLastAttemptAt: new Date()
        });
    } catch (error) {
        if (error.code === 11000) return null;
        throw error;
    }

    // The notification is already persisted. An SMTP outage must never undo a
    // committed expense or budget update; the in-app notification remains.
    try {
        const user = await User.findById(userId).select("name email");
        if (!user?.email) throw new Error("The user's email address is unavailable.");
        await sendBudgetThresholdEmailForNotification(notification, user);
        notification.emailStatus = "sent";
        notification.emailSentAt = new Date();
        notification.emailLastAttemptAt = new Date();
        notification.emailLastError = null;
    } catch (error) {
        notification.emailStatus = "failed";
        notification.emailLastError = String(error.message || "Email delivery failed.").slice(0, 300);
    }
    await notification.save();
    return notification;
}

async function retryFailedBudgetEmails(userId) {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const candidates = await Notification.find({
        userId,
        type: "budget_threshold",
        emailStatus: { $in: ["failed", "pending"] },
        emailAttempts: { $lt: 3 },
        emailLastAttemptAt: { $lte: cutoff }
    }).sort({ createdAt: -1 }).limit(5).select("_id");
    if (!candidates.length) return;
    const user = await User.findById(userId).select("name email");
    if (!user?.email) return;

    for (const candidate of candidates) {
        // Atomically claim an expired retry so simultaneous tab refreshes do
        // not send the same email more than once.
        const notification = await Notification.findOneAndUpdate(
            {
                _id: candidate._id,
                userId,
                type: "budget_threshold",
                emailStatus: { $in: ["failed", "pending"] },
                emailAttempts: { $lt: 3 },
                emailLastAttemptAt: { $lte: cutoff }
            },
            {
                $set: { emailStatus: "pending", emailLastAttemptAt: new Date() },
                $inc: { emailAttempts: 1 }
            },
            { new: true }
        );
        if (!notification) continue;

        try {
            await sendBudgetThresholdEmailForNotification(notification, user);
            notification.emailStatus = "sent";
            notification.emailSentAt = new Date();
            notification.emailLastError = null;
        } catch (error) {
            notification.emailStatus = "failed";
            notification.emailLastError = String(error.message || "Email delivery failed.").slice(0, 300);
        }
        await notification.save();
    }
}

module.exports = {
    appUrl,
    createOrRefreshInvitationNotification,
    sendInvitationEmail,
    createBudgetThresholdNotification,
    retryFailedBudgetEmails
};
