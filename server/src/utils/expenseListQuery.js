const mongoose = require("mongoose");
const User = require("../models/User");
const ApiError = require("./ApiError");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");

const ALLOWED_STATUSES = new Set(["active", "reversed", "deleted"]);
const ALLOWED_SORTS = new Set(["newest", "oldest", "highest", "lowest"]);
const IST_OFFSET = "+05:30";

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds an aggregation pipeline for expense-description autocomplete.
 * Suggestions are prefix matches ("D" => "Dinner", "Desert"), deduplicated
 * without regard to case and always constrained by the caller's ledger filter.
 */
function buildExpenseDescriptionSuggestionPipeline(prefix, filter, limit = 12) {
    const normalized = String(prefix || "").trim().replace(/\s+/g, " ");
    if (!normalized) return [];
    if (normalized.length > 80) {
        throw new ApiError(400, "Search text must be 80 characters or fewer.");
    }

    const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 20) : 12;
    return [
        {
            $match: {
                $and: [
                    filter,
                    { description: { $regex: `^${escapeRegex(normalized)}`, $options: "i" } }
                ]
            }
        },
        {
            $group: {
                _id: { $toLower: "$description" },
                description: { $first: "$description" }
            }
        },
        { $sort: { description: 1 } },
        { $limit: safeLimit },
        { $project: { _id: 0, description: 1 } }
    ];
}

function parseOptionalId(value, label, allowedIds) {
    if (value === undefined || value === null || value === "") return null;
    const id = String(value).toLowerCase();
    if (!mongoose.isValidObjectId(id) || !allowedIds.has(id)) {
        throw new ApiError(400, `Choose a valid ${label} from this ledger.`);
    }
    return new mongoose.Types.ObjectId(id);
}

function parseOptionalPaise(value, label) {
    if (value === undefined || value === null || value === "") return null;
    const amount = Number(value);
    if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new ApiError(400, `${label} must be a valid non-negative amount in paise.`);
    }
    return amount;
}

function parseIstDate(value, label, { exclusiveNextDay = false } = {}) {
    if (value === undefined || value === null || value === "") return null;
    const normalized = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
        throw new ApiError(400, `${label} must be a valid date.`);
    }

    const [year, month, day] = normalized.split("-").map(Number);
    const calendarCheck = new Date(Date.UTC(year, month - 1, day));
    if (calendarCheck.getUTCFullYear() !== year || calendarCheck.getUTCMonth() !== month - 1 || calendarCheck.getUTCDate() !== day) {
        throw new ApiError(400, `${label} must be a valid date.`);
    }
    const date = new Date(`${normalized}T00:00:00.000${IST_OFFSET}`);
    if (exclusiveNextDay) date.setTime(date.getTime() + 24 * 60 * 60 * 1000);
    return date;
}

function parsePagination(query) {
    const rawPage = query.page === undefined ? 1 : Number(query.page);
    const rawLimit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isInteger(rawPage) || rawPage < 1 || rawPage > 100000) {
        throw new ApiError(400, "Page must be a positive integer.");
    }
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        throw new ApiError(400, "Page size must be between 1 and 100.");
    }
    return { page: rawPage, limit: rawLimit };
}

/**
 * Builds a strictly ledger-scoped MongoDB query for expense search/filtering.
 * Search by text is limited to expense descriptions and names of participants
 * already belonging to the current group or exact non-group ledger.
 */
async function buildExpenseListQuery(query, baseFilter, allowedUserIds) {
    const allowedIds = new Set(allowedUserIds.map((id) => String(id).toLowerCase()));
    const conditions = [baseFilter];
    const q = String(query.q || "").trim().replace(/\s+/g, " ");

    if (q.length > 80) throw new ApiError(400, "Search text must be 80 characters or fewer.");
    if (q) {
        const escaped = escapeRegex(q);
        const matchingUsers = await User.find({
            _id: { $in: [...allowedIds] },
            name: { $regex: escaped, $options: "i" }
        }).select("_id").lean();
        const matchingIds = matchingUsers.map((person) => person._id);
        const searchClauses = [{ description: { $regex: escaped, $options: "i" } }];
        if (matchingIds.length) {
            searchClauses.push(
                { paidBy: { $in: matchingIds } },
                { "splits.memberId": { $in: matchingIds } }
            );
        }
        conditions.push({ $or: searchClauses });
    }

    const paidBy = parseOptionalId(query.paidBy, "payer", allowedIds);
    if (paidBy) conditions.push({ paidBy });

    const participant = parseOptionalId(query.participant, "participant", allowedIds);
    if (participant) conditions.push({ "splits.memberId": participant });

    const category = query.category ? String(query.category) : "";
    if (category) {
        if (!EXPENSE_CATEGORIES.includes(category)) throw new ApiError(400, "Choose a valid expense category.");
        if (category === "uncategorized") {
            conditions.push({ $or: [
                { category: "uncategorized" },
                { category: { $exists: false } },
                { category: null }
            ] });
        } else {
            conditions.push({ category });
        }
    }

    const status = query.status ? String(query.status) : "";
    if (status) {
        if (!ALLOWED_STATUSES.has(status)) throw new ApiError(400, "Choose a valid expense status.");
        if (status === "active") {
            // Missing status is treated as active for legacy expense documents.
            conditions.push({ $or: [
                { status: "active" },
                { status: { $exists: false } },
                { status: null }
            ] });
        } else {
            conditions.push({ status });
        }
    }

    const dateFrom = parseIstDate(query.dateFrom, "Start date");
    const dateTo = parseIstDate(query.dateTo, "End date", { exclusiveNextDay: true });
    if (dateFrom && dateTo && dateFrom >= dateTo) {
        throw new ApiError(400, "End date must be on or after the start date.");
    }
    if (dateFrom || dateTo) {
        const createdAt = {};
        if (dateFrom) createdAt.$gte = dateFrom;
        if (dateTo) createdAt.$lt = dateTo;
        conditions.push({ createdAt });
    }

    const minAmountPaise = parseOptionalPaise(query.minAmountPaise, "Minimum amount");
    const maxAmountPaise = parseOptionalPaise(query.maxAmountPaise, "Maximum amount");
    if (minAmountPaise !== null && maxAmountPaise !== null && minAmountPaise > maxAmountPaise) {
        throw new ApiError(400, "Maximum amount must be greater than or equal to minimum amount.");
    }
    if (minAmountPaise !== null || maxAmountPaise !== null) {
        const totalPaise = {};
        if (minAmountPaise !== null) totalPaise.$gte = minAmountPaise;
        if (maxAmountPaise !== null) totalPaise.$lte = maxAmountPaise;
        conditions.push({ totalPaise });
    }

    const sortValue = query.sort ? String(query.sort) : "newest";
    if (!ALLOWED_SORTS.has(sortValue)) throw new ApiError(400, "Choose a valid expense sort order.");
    const sort = sortValue === "oldest"
        ? { createdAt: 1, _id: 1 }
        : sortValue === "highest"
            ? { totalPaise: -1, createdAt: -1, _id: -1 }
            : sortValue === "lowest"
                ? { totalPaise: 1, createdAt: -1, _id: -1 }
                : { createdAt: -1, _id: -1 };

    const { page, limit } = parsePagination(query);
    return {
        filter: conditions.length === 1 ? baseFilter : { $and: conditions },
        sort,
        page,
        limit
    };
}

module.exports = { buildExpenseListQuery, buildExpenseDescriptionSuggestionPipeline };
