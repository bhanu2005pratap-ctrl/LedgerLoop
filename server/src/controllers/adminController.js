const User = require("../models/User");
const Group = require("../models/Group");
const Expense = require("../models/Expense");
const DirectExpense = require("../models/DirectExpense");
const Settlement = require("../models/Settlement");
const DirectSettlement = require("../models/DirectSettlement");
const Budget = require("../models/Budget");
const Notification = require("../models/Notification");
const GroupInvitation = require("../models/GroupInvitation");
const GroupActivity = require("../models/GroupActivity");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");

const MAX_PAGE_SIZE = 50;
const ACTIVE_STATUS_QUERY = { $or: [{ status: "active" }, { status: { $exists: false } }] };

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function countAndSum(Model, match = {}) {
    const [count, result] = await Promise.all([
        Model.countDocuments(match),
        Model.aggregate([
            { $match: match },
            { $group: { _id: null, totalPaise: { $sum: "$totalPaise" } } }
        ])
    ]);
    return { count, totalPaise: Number(result[0]?.totalPaise || 0) };
}

const getOverview = asyncHandler(async (_req, res) => {
    const now = new Date();
    const last7Days = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const last30Days = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
        registeredUsers,
        verifiedUsers,
        unverifiedUsers,
        newUsers7d,
        newUsers30d,
        totalGroups,
        activeGroups,
        allGroupExpenses,
        activeGroupExpenses,
        allDirectExpenses,
        activeDirectExpenses,
        groupSettlements,
        directSettlements,
        budgets,
        notifications,
        unreadNotifications,
        pendingInvitations,
        groupActivities,
        recentUsers,
        recentGroups,
        signupRows
    ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ emailVerified: true }),
        User.countDocuments({ emailVerified: { $ne: true } }),
        User.countDocuments({ createdAt: { $gte: last7Days } }),
        User.countDocuments({ createdAt: { $gte: last30Days } }),
        Group.countDocuments({}),
        Group.countDocuments({ "members.membershipStatus": "active" }),
        countAndSum(Expense),
        countAndSum(Expense, ACTIVE_STATUS_QUERY),
        countAndSum(DirectExpense),
        countAndSum(DirectExpense, ACTIVE_STATUS_QUERY),
        Promise.all([
            Settlement.countDocuments({}),
            Settlement.aggregate([{ $group: { _id: null, totalPaise: { $sum: "$amountPaise" } } }])
        ]),
        Promise.all([
            DirectSettlement.countDocuments({}),
            DirectSettlement.aggregate([{ $group: { _id: null, totalPaise: { $sum: "$amountPaise" } } }])
        ]),
        Budget.countDocuments({}),
        Notification.countDocuments({}),
        Notification.countDocuments({ readAt: null }),
        GroupInvitation.countDocuments({ status: "pending", expiresAt: { $gt: now } }),
        GroupActivity.countDocuments({}),
        User.find({}).select("name email role emailVerified createdAt").sort({ createdAt: -1, _id: -1 }).limit(8).lean(),
        Group.find({}).select("name createdAt createdBy members").sort({ createdAt: -1, _id: -1 }).limit(8).populate("createdBy", "name").lean(),
        User.aggregate([
            { $match: { createdAt: { $gte: last30Days } } },
            { $group: {
                _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } },
                count: { $sum: 1 }
            } },
            { $sort: { _id: 1 } }
        ])
    ]);

    const signupMap = new Map(signupRows.map((row) => [row._id, row.count]));
    const signupTrend = [];
    for (let offset = 29; offset >= 0; offset -= 1) {
        const date = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
        const dateKey = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
        }).format(date);
        signupTrend.push({ date: dateKey, count: signupMap.get(dateKey) || 0 });
    }

    res.json({
        success: true,
        data: {
            generatedAt: now,
            users: {
                total: registeredUsers,
                verified: verifiedUsers,
                unverified: unverifiedUsers,
                newLast7Days: newUsers7d,
                newLast30Days: newUsers30d
            },
            groups: { total: totalGroups, active: activeGroups },
            groupExpenses: { total: allGroupExpenses.count, active: activeGroupExpenses.count, activeTotalPaise: activeGroupExpenses.totalPaise },
            nonGroupExpenses: { total: allDirectExpenses.count, active: activeDirectExpenses.count, activeTotalPaise: activeDirectExpenses.totalPaise },
            groupSettlements: { total: groupSettlements[0], totalPaise: Number(groupSettlements[1][0]?.totalPaise || 0) },
            nonGroupSettlements: { total: directSettlements[0], totalPaise: Number(directSettlements[1][0]?.totalPaise || 0) },
            budgets: { total: budgets },
            notifications: { total: notifications, unread: unreadNotifications },
            pendingInvitations,
            groupActivities,
            signupTrend,
            recentUsers,
            recentGroups: recentGroups.map((group) => ({
                _id: group._id,
                name: group.name,
                createdAt: group.createdAt,
                createdBy: group.createdBy?.name || "Unknown",
                activeMembers: (group.members || []).filter((member) => member.membershipStatus !== "inactive").length
            }))
        }
    });
});

const listUsers = asyncHandler(async (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const search = String(req.query.q || "").trim().slice(0, 120);
    const verification = String(req.query.verification || "all");
    const role = String(req.query.role || "all");
    const sort = String(req.query.sort || "newest");

    if (!["all", "verified", "unverified"].includes(verification)) {
        throw new ApiError(400, "Invalid verification filter.");
    }
    if (!["all", "user", "admin"].includes(role)) throw new ApiError(400, "Invalid role filter.");
    if (!["newest", "oldest"].includes(sort)) throw new ApiError(400, "Invalid sort option.");

    const filter = {};
    if (search) {
        const regex = new RegExp(escapeRegex(search), "i");
        filter.$or = [{ name: regex }, { email: regex }];
    }
    if (verification === "verified") filter.emailVerified = true;
    if (verification === "unverified") filter.emailVerified = { $ne: true };
    if (role !== "all") filter.role = role;

    const [total, users] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select("name email role emailVerified createdAt")
            .sort(sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean()
    ]);

    res.json({
        success: true,
        data: {
            users,
            pagination: { page, limit, total, pages: Math.ceil(total / limit) }
        }
    });
});

module.exports = { getOverview, listUsers };
