const mongoose = require("mongoose");
const { z } = require("zod");
const Group = require("../models/Group");
const User = require("../models/User");
const LedgerEntry = require("../models/LedgerEntry");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const parseWithSchema = require("../utils/validate");
const { recordGroupActivity } = require("../services/groupActivityService");

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);

const createGroupSchema = z.object({
    name: z.string().trim().min(2).max(80),
    memberIds: z.array(objectIdSchema).max(49).optional().default([])
}).strict();

const addMemberSchema = z.object({
    email: z.string().trim().email().max(254)
}).strict();

const updateGroupSchema = z.object({
    name: z.string().trim().min(2).max(80)
}).strict();

const leaveGroupSchema = z.object({
    // Required only when the current group owner is leaving.
    transferOwnershipTo: objectIdSchema.optional()
}).strict();

function getMemberId(member) {
    return String(member.userId?._id ?? member.userId).toLowerCase();
}

function isActiveMember(member) {
    // Missing status on legacy rows means active.
    return member.membershipStatus !== "inactive";
}

function assertGroupMember(group, userId) {
    const isMember = group.members.some((member) =>
        getMemberId(member) === String(userId).toLowerCase() && isActiveMember(member)
    );

    if (!isMember) {
        throw new ApiError(403, "You are not an active member of this group.");
    }
}

async function getMemberBalancePaise(groupId, memberId, session) {
    let aggregation = LedgerEntry.aggregate([
        { $match: { groupId: new mongoose.Types.ObjectId(String(groupId)), memberId: new mongoose.Types.ObjectId(String(memberId)) } },
        { $group: { _id: null, balancePaise: { $sum: "$deltaPaise" } } }
    ]);
    if (session) aggregation = aggregation.session(session);
    const [row] = await aggregation;
    const balancePaise = row?.balancePaise || 0;

    if (!Number.isSafeInteger(balancePaise)) {
        throw new ApiError(409, "Your group balance exceeded safe integer precision. Contact the group owner.");
    }
    return balancePaise;
}

async function lockGroupForMembershipChange(groupId, session) {
    const result = await Group.updateOne(
        { _id: groupId },
        { $inc: { ledgerVersion: 1 } },
        { session }
    );
    if (result.matchedCount !== 1) throw new ApiError(404, "Group not found.");

    const group = await Group.findById(groupId).session(session);
    if (!group) throw new ApiError(404, "Group not found.");
    return group;
}

const createGroup = asyncHandler(async (req, res) => {
    const input = parseWithSchema(createGroupSchema, req.body);
    const uniqueMemberIds = [...new Set(input.memberIds.map((id) => id.toLowerCase()))];

    if (uniqueMemberIds.length !== input.memberIds.length) {
        throw new ApiError(400, "Duplicate member IDs are not allowed.");
    }

    const requestedIds = uniqueMemberIds.filter((id) => id !== String(req.user._id).toLowerCase());
    const users = requestedIds.length
        ? await User.find({ _id: { $in: requestedIds } }).select("_id name")
        : [];

    if (users.length !== requestedIds.length) {
        throw new ApiError(400, "One or more member IDs do not exist.");
    }

    const members = [
        { userId: req.user._id, role: "owner", membershipStatus: "active" },
        ...users.map((user) => ({ userId: user._id, role: "member", membershipStatus: "active" }))
    ];

    const session = await mongoose.startSession();
    let createdGroupId;
    try {
        await session.withTransaction(async () => {
            const [group] = await Group.create([{
                name: input.name,
                createdBy: req.user._id,
                members
            }], { session });

            await recordGroupActivity({
                groupId: group._id,
                type: "group.created",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "group",
                entityId: group._id,
                details: { groupName: group.name },
                session
            });

            for (const member of users) {
                await recordGroupActivity({
                    groupId: group._id,
                    type: "member.joined",
                    actorId: req.user._id,
                    actorName: req.user.name,
                    entityType: "member",
                    entityId: member._id,
                    details: { memberName: member.name, joinedVia: "group_creation" },
                    session
                });
            }

            createdGroupId = group._id;
        });
    } finally {
        await session.endSession();
    }

    const populatedGroup = await Group.findById(createdGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");

    res.status(201).json({ success: true, data: { group: populatedGroup } });
});

const listGroups = asyncHandler(async (req, res) => {
    const groups = await Group.find({
        members: { $elemMatch: { userId: req.user._id, membershipStatus: { $ne: "inactive" } } }
    })
        .sort({ updatedAt: -1 })
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");

    res.json({ success: true, data: { groups } });
});

const getGroup = asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.groupId)) throw new ApiError(400, "Invalid group ID.");

    const group = await Group.findById(req.params.groupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");

    if (!group) throw new ApiError(404, "Group not found.");
    assertGroupMember(group, req.user._id);
    res.json({ success: true, data: { group } });
});

const addMember = asyncHandler(async (req, res) => {
    const input = parseWithSchema(addMemberSchema, req.body);
    if (!mongoose.isValidObjectId(req.params.groupId)) throw new ApiError(400, "Invalid group ID.");

    const user = await User.findOne({ email: input.email.toLowerCase() }).select("_id name");
    if (!user) throw new ApiError(404, "No LedgerLoop user found with this email.");

    const session = await mongoose.startSession();
    let updatedGroupId;
    try {
        await session.withTransaction(async () => {
            let group = await Group.findById(req.params.groupId).session(session);
            if (!group) throw new ApiError(404, "Group not found.");
            assertGroupMember(group, req.user._id);
            if (String(group.createdBy).toLowerCase() !== String(req.user._id).toLowerCase()) {
                throw new ApiError(403, "Only the group owner can add members.");
            }

            group = await lockGroupForMembershipChange(group._id, session);
            assertGroupMember(group, req.user._id);
            if (String(group.createdBy).toLowerCase() !== String(req.user._id).toLowerCase()) {
                throw new ApiError(403, "Only the group owner can add members.");
            }

            const existing = group.members.find((member) => getMemberId(member) === String(user._id).toLowerCase());
            if (existing && isActiveMember(existing)) throw new ApiError(409, "This user is already in the group.");
            if (existing) {
                existing.membershipStatus = "active";
                existing.joinedAt = new Date();
                existing.rejoinedAt = new Date();
                existing.removedAt = undefined;
            } else {
                group.members.push({ userId: user._id, role: "member", membershipStatus: "active" });
            }

            await group.save({ session });
            await recordGroupActivity({
                groupId: group._id,
                type: "member.joined",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: user._id,
                details: { memberName: user.name, joinedVia: "owner_added" },
                session
            });
            updatedGroupId = group._id;
        });
    } finally {
        await session.endSession();
    }

    const populatedGroup = await Group.findById(updatedGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");
    res.status(200).json({ success: true, data: { group: populatedGroup } });
});

// Owner-managed removal uses the same zero-balance and ledger serialization rule as self-leave.
const removeMember = asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.groupId) || !mongoose.isValidObjectId(req.params.userId)) {
        throw new ApiError(400, "Invalid group or member ID.");
    }

    const session = await mongoose.startSession();
    let updatedGroupId;
    try {
        await session.withTransaction(async () => {
            let group = await Group.findById(req.params.groupId).session(session);
            if (!group) throw new ApiError(404, "Group not found.");
            assertGroupMember(group, req.user._id);
            if (String(group.createdBy).toLowerCase() !== String(req.user._id).toLowerCase()) {
                throw new ApiError(403, "Only the group owner can remove members.");
            }
            if (String(req.params.userId).toLowerCase() === String(group.createdBy).toLowerCase()) {
                throw new ApiError(400, "The group owner cannot remove themselves. Use Leave group and transfer ownership.");
            }

            group = await lockGroupForMembershipChange(group._id, session);
            assertGroupMember(group, req.user._id);
            if (String(group.createdBy).toLowerCase() !== String(req.user._id).toLowerCase()) {
                throw new ApiError(403, "Only the group owner can remove members.");
            }

            const target = group.members.find((member) => getMemberId(member) === String(req.params.userId).toLowerCase());
            if (!target || !isActiveMember(target)) throw new ApiError(404, "Active group member not found.");

            const balancePaise = await getMemberBalancePaise(group._id, req.params.userId, session);
            if (balancePaise !== 0) {
                throw new ApiError(409, "This member has an outstanding group balance. Settle it before removing them.");
            }

            target.membershipStatus = "inactive";
            target.removedAt = new Date();
            // lockGroupForMembershipChange already incremented ledgerVersion.
            await group.save({ session });
            const removedUser = await User.findById(req.params.userId).select("name").session(session).lean();
            await recordGroupActivity({
                groupId: group._id,
                type: "member.removed",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: req.params.userId,
                details: { memberName: removedUser?.name || "Group member" },
                session
            });
            updatedGroupId = group._id;
        });
    } finally {
        await session.endSession();
    }

    const populatedGroup = await Group.findById(updatedGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");
    res.json({ success: true, data: { group: populatedGroup } });
});

// A member may leave only after their net group ledger balance is exactly zero.
// Owners must nominate an active successor so the group always retains an owner.
const leaveGroup = asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.groupId)) throw new ApiError(400, "Invalid group ID.");
    const input = parseWithSchema(leaveGroupSchema, req.body || {});
    const session = await mongoose.startSession();
    let updatedGroupId;

    try {
        await session.withTransaction(async () => {
            let group = await Group.findById(req.params.groupId).session(session);
            if (!group) throw new ApiError(404, "Group not found.");
            assertGroupMember(group, req.user._id);

            group = await lockGroupForMembershipChange(group._id, session);
            assertGroupMember(group, req.user._id);

            const leavingMember = group.members.find((member) => getMemberId(member) === String(req.user._id).toLowerCase());
            const balancePaise = await getMemberBalancePaise(group._id, req.user._id, session);
            if (balancePaise !== 0) {
                const outstanding = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })
                    .format(Math.abs(balancePaise) / 100);
                throw new ApiError(409, `You cannot leave this group while an outstanding balance of ${outstanding} remains. Settle all payments first.`);
            }

            const isOwner = String(group.createdBy).toLowerCase() === String(req.user._id).toLowerCase();
            if (isOwner) {
                const otherActiveMembers = group.members.filter((member) =>
                    isActiveMember(member) && getMemberId(member) !== String(req.user._id).toLowerCase()
                );
                if (otherActiveMembers.length === 0) {
                    throw new ApiError(409, "You are the only active member. Add another member before leaving this group.");
                }
                if (!input.transferOwnershipTo) {
                    throw new ApiError(400, "Choose an active member to transfer group ownership to before leaving.");
                }

                const successor = otherActiveMembers.find((member) => getMemberId(member) === String(input.transferOwnershipTo).toLowerCase());
                if (!successor) throw new ApiError(400, "The new owner must be another active member of this group.");

                successor.role = "owner";
                group.createdBy = successor.userId;
                leavingMember.role = "member";
            } else if (input.transferOwnershipTo) {
                throw new ApiError(400, "Only the current group owner can transfer ownership while leaving.");
            }

            leavingMember.membershipStatus = "inactive";
            leavingMember.removedAt = new Date();
            await group.save({ session });

            if (isOwner) {
                const successor = group.members.find((member) => getMemberId(member) === String(group.createdBy).toLowerCase());
                const successorUser = successor
                    ? await User.findById(successor.userId).select("name").session(session).lean()
                    : null;
                await recordGroupActivity({
                    groupId: group._id,
                    type: "ownership.transferred",
                    actorId: req.user._id,
                    actorName: req.user.name,
                    entityType: "member",
                    entityId: group.createdBy,
                    details: { previousOwnerName: req.user.name, newOwnerName: successorUser?.name || "Group member" },
                    session
                });
            }

            await recordGroupActivity({
                groupId: group._id,
                type: "member.left",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: req.user._id,
                details: { memberName: req.user.name },
                session
            });
            updatedGroupId = group._id;
        });
    } finally {
        await session.endSession();
    }

    const populatedGroup = await Group.findById(updatedGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");

    res.json({
        success: true,
        message: "You have left the group. Your historical expenses remain available to the group.",
        data: { group: populatedGroup }
    });
});


// Active group members may rename a group. The rename and its activity event
// are committed atomically so the shared timeline cannot diverge from the group.
const updateGroup = asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.groupId)) throw new ApiError(400, "Invalid group ID.");
    const input = parseWithSchema(updateGroupSchema, req.body);
    const session = await mongoose.startSession();
    let updatedGroupId;
    try {
        await session.withTransaction(async () => {
            let group = await Group.findById(req.params.groupId).session(session);
            if (!group) throw new ApiError(404, "Group not found.");
            assertGroupMember(group, req.user._id);
            const previousName = group.name;
            if (previousName !== input.name) {
                group.name = input.name;
                await group.save({ session });
                await recordGroupActivity({
                    groupId: group._id,
                    type: "group.renamed",
                    actorId: req.user._id,
                    actorName: req.user.name,
                    entityType: "group",
                    entityId: group._id,
                    details: { previousName, newName: input.name },
                    session
                });
            }
            updatedGroupId = group._id;
        });
    } finally {
        await session.endSession();
    }
    const updatedGroup = await Group.findById(updatedGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");
    res.json({ success: true, data: { group: updatedGroup } });
});

module.exports = {
    createGroup,
    listGroups,
    getGroup,
    updateGroup,
    addMember,
    removeMember,
    leaveGroup,
    assertGroupMember
};
