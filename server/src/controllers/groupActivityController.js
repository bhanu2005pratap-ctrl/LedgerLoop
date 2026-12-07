const mongoose = require("mongoose");
const Group = require("../models/Group");
const GroupActivity = require("../models/GroupActivity");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const { assertGroupMember } = require("./groupController");

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function parseLimit(value) {
    if (value === undefined || value === "") return DEFAULT_LIMIT;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
        throw new ApiError(400, `Activity limit must be between 1 and ${MAX_LIMIT}.`);
    }
    return parsed;
}

function decodeCursor(value) {
    if (!value) return null;
    if (typeof value !== "string" || value.length > 300) {
        throw new ApiError(400, "Invalid activity cursor.");
    }

    try {
        const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
        const createdAt = new Date(parsed.createdAt);
        if (!mongoose.isValidObjectId(parsed.id) || Number.isNaN(createdAt.getTime())) {
            throw new Error("Malformed cursor values.");
        }
        return { createdAt, id: new mongoose.Types.ObjectId(parsed.id) };
    } catch (_error) {
        throw new ApiError(400, "Invalid activity cursor.");
    }
}

function encodeCursor(activity) {
    return Buffer.from(JSON.stringify({
        createdAt: activity.createdAt.toISOString(),
        id: String(activity._id)
    })).toString("base64url");
}

const listGroupActivity = asyncHandler(async (req, res) => {
    const { groupId } = req.params;
    if (!mongoose.isValidObjectId(groupId)) throw new ApiError(400, "Invalid group ID.");

    const group = await Group.findById(groupId).select("_id members");
    if (!group) throw new ApiError(404, "Group not found.");
    assertGroupMember(group, req.user._id);

    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const filter = { groupId: group._id };
    if (cursor) {
        filter.$or = [
            { createdAt: { $lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }
        ];
    }

    const rows = await GroupActivity.find(filter)
        .select("type actorName entityType entityId details createdAt")
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean();

    const hasMore = rows.length > limit;
    const activities = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore && activities.length
        ? encodeCursor(activities[activities.length - 1])
        : null;

    res.json({
        success: true,
        data: {
            activities,
            pagination: { limit, hasMore, nextCursor }
        }
    });
});

module.exports = { listGroupActivity };
