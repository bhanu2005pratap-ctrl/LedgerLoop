const mongoose = require("mongoose");
const Group = require("../models/Group");
const Expense = require("../models/Expense");
const DirectExpense = require("../models/DirectExpense");
const ApiError = require("../utils/ApiError");

const INDIA_OFFSET_MINUTES = 330;
const MAX_SAFE_PAISE = Number.MAX_SAFE_INTEGER;

function getIstMonthKey(date = new Date()) {
    const shifted = new Date(date.getTime() + INDIA_OFFSET_MINUTES * 60 * 1000);
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

function getIstMonthWindow(monthKey) {
    const [year, month] = String(monthKey).split("-").map(Number);
    const start = new Date(Date.UTC(year, month - 1, 1) - INDIA_OFFSET_MINUTES * 60 * 1000);
    const end = new Date(Date.UTC(year, month, 1) - INDIA_OFFSET_MINUTES * 60 * 1000);
    return { start, end };
}

function safePaise(value, label) {
    const amount = Number(value || 0);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_SAFE_PAISE) {
        throw new ApiError(409, `Budget ${label} exceeded safe currency precision.`);
    }
    return amount;
}

async function getPersonalCategorySpend({ userId, month }) {
    const { start, end } = getIstMonthWindow(month);
    const userObjectId = new mongoose.Types.ObjectId(String(userId));
    const groups = await Group.find({
        members: {
            $elemMatch: {
                userId: userObjectId,
                membershipStatus: { $ne: "inactive" }
            }
        }
    }).select("_id");

    const groupAggregation = groups.length
        ? Expense.aggregate([
            {
                $match: {
                    groupId: { $in: groups.map((group) => group._id) },
                    createdAt: { $gte: start, $lt: end },
                    $or: [
                        { status: "active" },
                        { status: { $exists: false } },
                        { status: null }
                    ]
                }
            },
            {
                $addFields: {
                    category: { $ifNull: ["$category", "uncategorized"] },
                    mySharePaise: {
                        $reduce: {
                            input: { $ifNull: ["$splits", []] },
                            initialValue: 0,
                            in: {
                                $cond: [
                                    { $eq: ["$$this.memberId", userObjectId] },
                                    { $add: ["$$value", "$$this.amountPaise"] },
                                    "$$value"
                                ]
                            }
                        }
                    }
                }
            },
            { $match: { mySharePaise: { $gt: 0 } } },
            {
                $group: {
                    _id: "$category",
                    spentPaise: { $sum: "$mySharePaise" },
                    expenseCount: { $sum: 1 }
                }
            }
        ])
        : Promise.resolve([]);

    const directAggregation = DirectExpense.aggregate([
        {
            $match: {
                participants: userObjectId,
                createdAt: { $gte: start, $lt: end },
                $or: [
                    { status: "active" },
                    { status: { $exists: false } },
                    { status: null }
                ]
            }
        },
        {
            $addFields: {
                category: { $ifNull: ["$category", "uncategorized"] },
                mySharePaise: {
                    $reduce: {
                        input: { $ifNull: ["$splits", []] },
                        initialValue: 0,
                        in: {
                            $cond: [
                                { $eq: ["$$this.memberId", userObjectId] },
                                { $add: ["$$value", "$$this.amountPaise"] },
                                "$$value"
                            ]
                        }
                    }
                }
            }
        },
        { $match: { mySharePaise: { $gt: 0 } } },
        {
            $group: {
                _id: "$category",
                spentPaise: { $sum: "$mySharePaise" },
                expenseCount: { $sum: 1 }
            }
        }
    ]);

    const [groupRows, directRows] = await Promise.all([groupAggregation, directAggregation]);
    const combined = new Map();
    for (const row of [...groupRows, ...directRows]) {
        const current = combined.get(row._id) || { category: row._id, spentPaise: 0, expenseCount: 0 };
        current.spentPaise += Number(row.spentPaise || 0);
        current.expenseCount += Number(row.expenseCount || 0);
        combined.set(row._id, current);
    }

    return [...combined.values()]
        .map((row) => ({
            category: row.category,
            spentPaise: safePaise(row.spentPaise, "personal category spending"),
            expenseCount: Number(row.expenseCount || 0)
        }))
        .sort((a, b) => b.spentPaise - a.spentPaise || a.category.localeCompare(b.category));
}

module.exports = { getPersonalCategorySpend, getIstMonthKey, getIstMonthWindow };
