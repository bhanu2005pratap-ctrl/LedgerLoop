const Budget = require("../models/Budget");
const { getPersonalCategorySpend, getIstMonthKey } = require("./personalSpendingService");
const { createBudgetThresholdNotification } = require("./notificationService");

function isThresholdReached(spentPaise, limitPaise, threshold) {
    return BigInt(spentPaise) * 100n >= BigInt(limitPaise) * BigInt(threshold);
}

async function evaluateBudgetThresholdsForUser(userId, month = getIstMonthKey()) {
    // Budget alerts are for the active calendar month only. Editing an old
    // budget should not cause a burst of stale historical emails.
    if (month !== getIstMonthKey()) return;

    const budgets = await Budget.find({ userId, month }).lean();
    if (!budgets.length) return;
    const spending = await getPersonalCategorySpend({ userId, month });
    const spendByCategory = new Map(spending.map((item) => [item.category, item.spentPaise]));

    for (const budget of budgets) {
        const spentPaise = spendByCategory.get(budget.category) || 0;
        if (spentPaise <= 0) continue;
        // If a single large expense skips multiple milestones, send only the
        // highest stage reached. Gradual spending still emits 50%, 90%, 100%.
        const threshold = [100, 90, 50].find((value) =>
            isThresholdReached(spentPaise, budget.limitPaise, value)
        );
        if (!threshold) continue;
        await createBudgetThresholdNotification({ userId, budget, spentPaise, threshold });
    }
}

async function evaluateBudgetThresholdsForUsers(userIds, { month = getIstMonthKey() } = {}) {
    const uniqueIds = [...new Set((userIds || []).map((value) => String(value)).filter(Boolean))];
    if (!uniqueIds.length || month !== getIstMonthKey()) return;
    await Promise.all(uniqueIds.map(async (userId) => {
        try {
            await evaluateBudgetThresholdsForUser(userId, month);
        } catch (error) {
            // Notification delivery must never turn a successfully committed
            // financial operation into an apparent failure for the client.
            console.error("Budget threshold notification failed:", error.message);
        }
    }));
}

module.exports = { evaluateBudgetThresholdsForUser, evaluateBudgetThresholdsForUsers };
