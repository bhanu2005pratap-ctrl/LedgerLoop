const mongoose = require("mongoose");
const Group = require("../models/Group");
const Expense = require("../models/Expense");
const DirectExpense = require("../models/DirectExpense");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");

const INDIA_OFFSET_MINUTES = 330;

function indiaShiftedDate(date) {
    return new Date(date.getTime() + INDIA_OFFSET_MINUTES * 60 * 1000);
}

function indiaMonthParts(date) {
    const shifted = indiaShiftedDate(date);
    return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
}

function indiaMonthStart(year, month) {
    return new Date(Date.UTC(year, month, 1) - INDIA_OFFSET_MINUTES * 60 * 1000);
}

function monthKey(year, month) {
    return `${year}-${String(month + 1).padStart(2, "0")}`;
}

function parseRange(range) {
    if (["1m", "3m", "6m", "12m", "all"].includes(range)) return range;
    return "6m";
}

function safePaise(value, label) {
    const amount = Number(value || 0);
    if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new ApiError(409, `Analytics ${label} exceeded safe currency precision.`);
    }
    return amount;
}

function rangeStartDate(range, now) {
    if (range === "all") return null;
    const monthCount = Number.parseInt(range, 10);
    const { year, month } = indiaMonthParts(now);
    return indiaMonthStart(year, month - monthCount + 1);
}

function buildMonthlySeries(rows, startDate, now) {
    const byMonth = new Map(rows.map((row) => [row._id, row]));
    const nowParts = indiaMonthParts(now);
    let cursor;

    if (startDate) {
        const startParts = indiaMonthParts(startDate);
        cursor = new Date(Date.UTC(startParts.year, startParts.month, 1));
    } else if (rows.length) {
        const [year, month] = rows[0]._id.split("-").map(Number);
        cursor = new Date(Date.UTC(year, month - 1, 1));
    } else {
        cursor = new Date(Date.UTC(nowParts.year, nowParts.month, 1));
    }

    const endCursor = new Date(Date.UTC(nowParts.year, nowParts.month, 1));
    const result = [];
    while (cursor <= endCursor) {
        const year = cursor.getUTCFullYear();
        const month = cursor.getUTCMonth();
        const key = monthKey(year, month);
        const row = byMonth.get(key) || {};
        const monthDate = indiaMonthStart(year, month);
        result.push({
            month: key,
            label: new Intl.DateTimeFormat("en-IN", {
                month: "short", year: "2-digit", timeZone: "Asia/Kolkata"
            }).format(monthDate),
            groupSpendPaise: safePaise(row.groupSpendPaise, "monthly group spend"),
            mySharePaise: safePaise(row.mySharePaise, "monthly personal share")
        });
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return result;
}

const ACTIVE_EXPENSE_MATCH = [
    { status: "active" },
    { status: { $exists: false } },
    { status: null }
];

async function aggregateGroupExpenses(groupIds, userId, startDate, now) {
    if (!groupIds.length) return {};
    const match = {
        groupId: { $in: groupIds },
        createdAt: { $lte: now },
        $or: ACTIVE_EXPENSE_MATCH
    };
    if (startDate) match.createdAt.$gte = startDate;

    const [result] = await Expense.aggregate([
        { $match: match },
        {
            $addFields: {
                category: { $ifNull: ["$category", "uncategorized"] },
                mySharePaise: {
                    $reduce: {
                        input: { $ifNull: ["$splits", []] },
                        initialValue: 0,
                        in: {
                            $cond: [
                                { $eq: ["$$this.memberId", userId] },
                                { $add: ["$$value", "$$this.amountPaise"] },
                                "$$value"
                            ]
                        }
                    }
                },
                paidByMe: { $eq: ["$paidBy", userId] }
            }
        },
        {
            $facet: {
                summary: [{
                    $group: {
                        _id: null,
                        groupSpendPaise: { $sum: "$totalPaise" },
                        mySharePaise: { $sum: "$mySharePaise" },
                        paidByMePaise: { $sum: { $cond: ["$paidByMe", "$totalPaise", 0] } },
                        activeExpenseCount: { $sum: 1 }
                    }
                }],
                monthly: [{
                    $group: {
                        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "Asia/Kolkata" } },
                        groupSpendPaise: { $sum: "$totalPaise" },
                        mySharePaise: { $sum: "$mySharePaise" }
                    }
                }, { $sort: { _id: 1 } }],
                categories: [{
                    $group: {
                        _id: "$category",
                        mySharePaise: { $sum: "$mySharePaise" },
                        myExpenseCount: { $sum: { $cond: [{ $gt: ["$mySharePaise", 0] }, 1, 0] } }
                    }
                }, { $sort: { mySharePaise: -1, _id: 1 } }],
                groups: [{
                    $group: {
                        _id: "$groupId",
                        groupSpendPaise: { $sum: "$totalPaise" },
                        mySharePaise: { $sum: "$mySharePaise" },
                        paidByMePaise: { $sum: { $cond: ["$paidByMe", "$totalPaise", 0] } },
                        activeExpenseCount: { $sum: 1 }
                    }
                }]
            }
        }
    ]);
    return result || {};
}

async function aggregateDirectExpenses(userId, startDate, now) {
    const match = {
        participants: userId,
        createdAt: { $lte: now },
        $or: ACTIVE_EXPENSE_MATCH
    };
    if (startDate) match.createdAt.$gte = startDate;

    const [result] = await DirectExpense.aggregate([
        { $match: match },
        {
            $addFields: {
                category: { $ifNull: ["$category", "uncategorized"] },
                mySharePaise: {
                    $reduce: {
                        input: { $ifNull: ["$splits", []] },
                        initialValue: 0,
                        in: {
                            $cond: [
                                { $eq: ["$$this.memberId", userId] },
                                { $add: ["$$value", "$$this.amountPaise"] },
                                "$$value"
                            ]
                        }
                    }
                },
                paidByMe: { $eq: ["$paidBy", userId] }
            }
        },
        {
            $facet: {
                summary: [{
                    $group: {
                        _id: null,
                        mySharePaise: { $sum: "$mySharePaise" },
                        paidByMePaise: { $sum: { $cond: ["$paidByMe", "$totalPaise", 0] } },
                        directExpenseCount: { $sum: 1 }
                    }
                }],
                monthly: [{
                    $group: {
                        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "Asia/Kolkata" } },
                        mySharePaise: { $sum: "$mySharePaise" }
                    }
                }, { $sort: { _id: 1 } }],
                categories: [{
                    $group: {
                        _id: "$category",
                        mySharePaise: { $sum: "$mySharePaise" },
                        myExpenseCount: { $sum: { $cond: [{ $gt: ["$mySharePaise", 0] }, 1, 0] } }
                    }
                }, { $sort: { mySharePaise: -1, _id: 1 } }]
            }
        }
    ]);
    return result || {};
}

function mergeMonthly(groupRows = [], directRows = []) {
    const byMonth = new Map();
    for (const row of groupRows) {
        byMonth.set(row._id, {
            _id: row._id,
            groupSpendPaise: Number(row.groupSpendPaise || 0),
            mySharePaise: Number(row.mySharePaise || 0)
        });
    }
    for (const row of directRows) {
        const current = byMonth.get(row._id) || { _id: row._id, groupSpendPaise: 0, mySharePaise: 0 };
        current.mySharePaise += Number(row.mySharePaise || 0);
        byMonth.set(row._id, current);
    }
    return [...byMonth.values()].sort((a, b) => a._id.localeCompare(b._id));
}

function mergeCategories(groupRows = [], directRows = []) {
    const byCategory = new Map();
    for (const row of [...groupRows, ...directRows]) {
        const category = row._id || "uncategorized";
        const current = byCategory.get(category) || { category, mySharePaise: 0, myExpenseCount: 0 };
        current.mySharePaise += Number(row.mySharePaise || 0);
        current.myExpenseCount += Number(row.myExpenseCount || 0);
        byCategory.set(category, current);
    }
    return [...byCategory.values()]
        .map((row) => ({
            category: row.category,
            mySharePaise: safePaise(row.mySharePaise, "category personal share"),
            myExpenseCount: row.myExpenseCount
        }))
        .filter((row) => row.mySharePaise > 0)
        .sort((a, b) => b.mySharePaise - a.mySharePaise || a.category.localeCompare(b.category));
}

const getAnalytics = asyncHandler(async (req, res) => {
    const range = parseRange(String(req.query.range || "6m"));
    const now = new Date();
    const startDate = rangeStartDate(range, now);
    const groups = await Group.find({
        members: { $elemMatch: { userId: req.user._id, membershipStatus: { $ne: "inactive" } } }
    }).select("_id name");
    const groupIds = groups.map((group) => group._id);
    const userId = new mongoose.Types.ObjectId(String(req.user._id));

    const [groupFacet, directFacet] = await Promise.all([
        aggregateGroupExpenses(groupIds, userId, startDate, now),
        aggregateDirectExpenses(userId, startDate, now)
    ]);
    const groupSummary = groupFacet.summary?.[0] || {};
    const directSummary = directFacet.summary?.[0] || {};

    const groupRows = new Map((groupFacet.groups || []).map((row) => [String(row._id), row]));
    const groupAnalytics = groups.map((group) => {
        const row = groupRows.get(String(group._id)) || {};
        return {
            groupId: String(group._id),
            groupName: group.name,
            groupSpendPaise: safePaise(row.groupSpendPaise, "group total"),
            mySharePaise: safePaise(row.mySharePaise, "personal group share"),
            paidByMePaise: safePaise(row.paidByMePaise, "payer total"),
            activeExpenseCount: Number(row.activeExpenseCount || 0)
        };
    }).sort((a, b) => b.mySharePaise - a.mySharePaise || b.groupSpendPaise - a.groupSpendPaise);

    res.json({
        success: true,
        data: {
            range,
            timezone: "Asia/Kolkata",
            summary: {
                groupSpendPaise: safePaise(groupSummary.groupSpendPaise, "group spend"),
                mySharePaise: safePaise(Number(groupSummary.mySharePaise || 0) + Number(directSummary.mySharePaise || 0), "personal share"),
                paidByMePaise: safePaise(Number(groupSummary.paidByMePaise || 0) + Number(directSummary.paidByMePaise || 0), "paid-by-you total"),
                activeExpenseCount: Number(groupSummary.activeExpenseCount || 0) + Number(directSummary.directExpenseCount || 0),
                directExpenseCount: Number(directSummary.directExpenseCount || 0),
                joinedGroupCount: groups.length
            },
            monthly: buildMonthlySeries(mergeMonthly(groupFacet.monthly, directFacet.monthly), startDate, now),
            categories: mergeCategories(groupFacet.categories, directFacet.categories),
            groups: groupAnalytics
        }
    });
});

module.exports = { getAnalytics };
