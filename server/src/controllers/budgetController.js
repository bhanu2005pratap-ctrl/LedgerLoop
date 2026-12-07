const Budget = require("../models/Budget");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const { getPersonalCategorySpend, getIstMonthKey } = require("../services/personalSpendingService");
const { evaluateBudgetThresholdsForUsers } = require("../services/budgetAlertService");

const MAX_SAFE_PAISE = Number.MAX_SAFE_INTEGER;

function safePaise(value, label) {
    const amount = Number(value || 0);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_SAFE_PAISE) {
        throw new ApiError(409, `Budget ${label} exceeded safe currency precision.`);
    }
    return amount;
}

function parseMonth(value) {
    const month = String(value || getIstMonthKey()).trim();
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) throw new ApiError(400, "Month must use YYYY-MM format.");

    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    if (year < 2000 || year > 2100 || monthNumber < 1 || monthNumber > 12) {
        throw new ApiError(400, "Choose a valid month between 2000 and 2100.");
    }
    return month;
}

const getBudgets = asyncHandler(async (req, res) => {
    const month = parseMonth(req.query.month);
    const [savedBudgets, spending] = await Promise.all([
        Budget.find({ userId: req.user._id, month }).lean(),
        getPersonalCategorySpend({ userId: req.user._id, month })
    ]);

    const budgetMap = new Map(savedBudgets.map((item) => [item.category, item]));
    const spendingMap = new Map(spending.map((item) => [item.category, item]));
    const categorySet = new Set([...budgetMap.keys(), ...spendingMap.keys()]);

    const categories = [...categorySet].map((category) => {
        const budget = budgetMap.get(category);
        const spend = spendingMap.get(category);
        const limitPaise = budget ? safePaise(budget.limitPaise, "category limit") : null;
        const spentPaise = safePaise(spend?.spentPaise, "category spending");
        const progressPercent = limitPaise === null
            ? null
            : Math.round((spentPaise / limitPaise) * 1000) / 10;
        const status = limitPaise === null
            ? "unbudgeted"
            : spentPaise > limitPaise
                ? "over"
                : spentPaise === limitPaise
                    ? "at"
                    : progressPercent >= 80
                        ? "near"
                        : "within";

        return {
            category,
            limitPaise,
            spentPaise,
            expenseCount: Number(spend?.expenseCount || 0),
            remainingPaise: limitPaise === null ? null : limitPaise - spentPaise,
            progressPercent,
            status,
            budgetId: budget ? String(budget._id) : null
        };
    }).sort((a, b) => {
        if (a.limitPaise !== null && b.limitPaise === null) return -1;
        if (a.limitPaise === null && b.limitPaise !== null) return 1;
        return b.spentPaise - a.spentPaise || a.category.localeCompare(b.category);
    });

    const totalBudgetPaise = categories.reduce(
        (total, item) => total + (item.limitPaise ?? 0), 0
    );
    const spentAgainstBudgetsPaise = categories.reduce(
        (total, item) => total + (item.limitPaise === null ? 0 : item.spentPaise), 0
    );
    const totalPersonalSpendPaise = categories.reduce(
        (total, item) => total + item.spentPaise, 0
    );
    const overBudgetCount = categories.filter((item) => item.status === "over").length;
    // Each category has its own limit. Do not let unused Grocery budget
    // silently cancel an overspend in Food & dining in the remaining figure.
    const remainingPaise = categories.reduce(
        (total, item) => total + (item.limitPaise === null ? 0 : Math.max(0, item.remainingPaise)), 0
    );
    const overBudgetPaise = categories.reduce(
        (total, item) => total + (item.limitPaise === null ? 0 : Math.max(0, -item.remainingPaise)), 0
    );
    if (!Number.isSafeInteger(remainingPaise) || !Number.isSafeInteger(overBudgetPaise)) {
        throw new ApiError(409, "Budget remaining amount exceeded safe currency precision.");
    }

    res.json({
        success: true,
        data: {
            month,
            timezone: "Asia/Kolkata",
            summary: {
                totalBudgetPaise: safePaise(totalBudgetPaise, "total monthly budget"),
                spentAgainstBudgetsPaise: safePaise(spentAgainstBudgetsPaise, "spending against budgets"),
                totalPersonalSpendPaise: safePaise(totalPersonalSpendPaise, "total personal spending"),
                remainingPaise,
                overBudgetPaise,
                budgetedCategoryCount: categories.filter((item) => item.limitPaise !== null).length,
                overBudgetCount
            },
            categories
        }
    });
});

const saveBudget = asyncHandler(async (req, res) => {
    const category = String(req.params.category || "").trim().toLowerCase();
    if (!EXPENSE_CATEGORIES.includes(category)) {
        throw new ApiError(400, "Choose a valid expense category.");
    }

    const month = parseMonth(req.body?.month);
    const limitPaise = req.body?.limitPaise;
    if (!Number.isSafeInteger(limitPaise) || limitPaise < 1) {
        throw new ApiError(400, "Monthly limit must be a positive amount in paise (up to two decimal places).");
    }

    let budget;
    try {
        budget = await Budget.findOneAndUpdate(
            { userId: req.user._id, month, category },
            { $set: { limitPaise } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
    } catch (error) {
        // A duplicate-key race can occur when two tabs create the same category.
        if (error.code !== 11000) throw error;
        budget = await Budget.findOneAndUpdate(
            { userId: req.user._id, month, category },
            { $set: { limitPaise } },
            { new: true, runValidators: true }
        );
    }

    // Saving or lowering a budget can itself place existing personal spending
    // beyond a threshold. The evaluator is idempotent and sends at most one
    // highest-stage alert per category/month.
    await evaluateBudgetThresholdsForUsers([req.user._id], { month });

    res.json({
        success: true,
        message: "Monthly budget saved.",
        data: { budget }
    });
});

const deleteBudget = asyncHandler(async (req, res) => {
    const category = String(req.params.category || "").trim().toLowerCase();
    if (!EXPENSE_CATEGORIES.includes(category)) {
        throw new ApiError(400, "Choose a valid expense category.");
    }
    const month = parseMonth(req.query.month);
    const result = await Budget.deleteOne({ userId: req.user._id, month, category });
    if (!result.deletedCount) throw new ApiError(404, "No budget exists for this category and month.");

    res.json({
        success: true,
        message: "Monthly budget removed.",
        data: { month, category }
    });
});

module.exports = { getBudgets, saveBudget, deleteBudget };
