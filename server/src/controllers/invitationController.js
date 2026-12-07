const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { z } = require("zod");
const Group = require("../models/Group");
const GroupInvitation = require("../models/GroupInvitation");
const GroupJoinLink = require("../models/GroupJoinLink");
const User = require("../models/User");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const parseWithSchema = require("../utils/validate");
const { assertGroupMember } = require("./groupController");
const {
    createOrRefreshInvitationNotification,
    sendInvitationEmail
} = require("../services/notificationService");
const Notification = require("../models/Notification");
const { recordGroupActivity } = require("../services/groupActivityService");

async function safelyCreateInvitationNotification(payload) {
    try {
        return await createOrRefreshInvitationNotification(payload);
    } catch (error) {
        // The invitation itself is already persisted. Notification storage
        // trouble must not make the sender believe the invitation failed.
        console.error("Could not persist group invitation notification:", error.message);
        return null;
    }
}

const INVITATION_TTL_DAYS = 7;
const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;

const createInvitationSchema = z.object({
    email: z.string().trim().email().max(254)
}).strict();

function createRawToken() {
    return crypto.randomBytes(32).toString("base64url");
}

function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function invitationUrl(token) {
    const origin = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
        .split(",")[0]
        .trim()
        .replace(/\/$/, "");
    return `${origin}/invite/${encodeURIComponent(token)}`;
}

function maskEmail(email) {
    const [local = "", domain = ""] = String(email || "").split("@");
    if (!domain) return "invited email";
    const visible = local.length <= 2 ? local.slice(0, 1) : `${local[0]}${"•".repeat(Math.min(5, local.length - 2))}${local.at(-1)}`;
    return `${visible}@${domain}`;
}

function canManageInvitation(group, invitation, userId) {
    return String(group.createdBy) === String(userId) ||
        String(invitation.invitedBy) === String(userId);
}

async function loadGroupForMember(groupId, userId, session = null) {
    if (!mongoose.isValidObjectId(groupId)) throw new ApiError(400, "Invalid group ID.");
    let query = Group.findById(groupId);
    if (session) query = query.session(session);
    const group = await query;
    if (!group) throw new ApiError(404, "Group not found.");
    assertGroupMember(group, userId);
    return group;
}

function invitationResponse(invitation) {
    const value = invitation.toObject ? invitation.toObject() : invitation;
    delete value.tokenHash;
    delete value.emailLastError;
    return value;
}

const createInvitation = asyncHandler(async (req, res) => {
    const input = parseWithSchema(createInvitationSchema, req.body);
    const group = await loadGroupForMember(req.params.groupId, req.user._id);
    const email = input.email.toLowerCase();
    const activeMemberCount = group.members.filter((member) => member.membershipStatus !== "inactive").length;
    if (activeMemberCount >= 50) {
        throw new ApiError(409, "This group has reached its 50-member limit.");
    }

    const existingUser = await User.findOne({ email }).select("_id email name");
    if (existingUser) {
        const isActiveMember = group.members.some((member) =>
            String(member.userId) === String(existingUser._id) && member.membershipStatus !== "inactive"
        );
        if (isActiveMember) throw new ApiError(409, "This person is already an active member of the group.");
    }

    const now = new Date();
    const existingPending = await GroupInvitation.findOne({
        groupId: group._id,
        email,
        status: "pending"
    });

    if (existingPending && existingPending.expiresAt > now) {
        throw new ApiError(409, "A pending invitation already exists for this email. Resend it from the invitations list.");
    }
    if (existingPending) {
        existingPending.status = "expired";
        await existingPending.save();
    }

    const token = createRawToken();
    let invitation;
    try {
        invitation = await GroupInvitation.create({
            groupId: group._id,
            email,
            inviteeUserId: existingUser?._id || null,
            invitedBy: req.user._id,
            tokenHash: hashToken(token),
            status: "pending",
            expiresAt: new Date(now.getTime() + INVITATION_TTL_MS)
        });
    } catch (error) {
        if (error.code === 11000) {
            throw new ApiError(409, "A pending invitation already exists for this email.");
        }
        throw error;
    }

    const inviteUrl = invitationUrl(token);
    let emailStatus = "sent";
    try {
        await sendInvitationEmail({
            to: email,
            recipientName: existingUser?.name || "there",
            inviterName: req.user.name || "A LedgerLoop member",
            groupName: group.name,
            inviteUrl,
            expiresAt: invitation.expiresAt
        });
        invitation.emailStatus = "sent";
        invitation.emailSentAt = new Date();
    } catch (error) {
        emailStatus = "failed";
        invitation.emailStatus = "failed";
        invitation.emailLastError = String(error.message || "Email delivery failed.").slice(0, 300);
    }
    await invitation.save();
    await recordGroupActivity({
        groupId: group._id,
        type: "member.invited",
        actorId: req.user._id,
        actorName: req.user.name,
        entityType: "invitation",
        entityId: invitation._id,
        details: {
            inviteeName: existingUser?.name || null,
            channel: "email",
            emailStatus
        }
    });

    if (existingUser) {
        await safelyCreateInvitationNotification({
            userId: existingUser._id,
            invitationId: invitation._id,
            groupId: group._id,
            groupName: group.name,
            inviterName: req.user.name || "A group member",
            emailStatus,
            refresh: true
        });
    }

    res.status(201).json({
        success: true,
        data: {
            invitation: invitationResponse(invitation),
            inviteUrl,
            recipientHasAccount: Boolean(existingUser),
            delivery: { inApp: Boolean(existingUser), email: emailStatus }
        }
    });
});

const listInvitations = asyncHandler(async (req, res) => {
    const group = await loadGroupForMember(req.params.groupId, req.user._id);
    const now = new Date();
    await GroupInvitation.updateMany(
        { groupId: group._id, status: "pending", expiresAt: { $lte: now } },
        { $set: { status: "expired" } }
    );

    const invitations = await GroupInvitation.find({ groupId: group._id })
        .select("-tokenHash -emailLastError")
        .sort({ createdAt: -1 })
        .limit(100)
        .populate("invitedBy", "name email")
        .populate("acceptedBy", "name email")
        .populate("revokedBy", "name email");

    res.json({ success: true, data: { invitations } });
});

const resendInvitation = asyncHandler(async (req, res) => {
    const { groupId, invitationId } = req.params;
    if (!mongoose.isValidObjectId(invitationId)) throw new ApiError(400, "Invalid invitation ID.");
    const group = await loadGroupForMember(groupId, req.user._id);
    const invitation = await GroupInvitation.findOne({ _id: invitationId, groupId: group._id });
    if (!invitation) throw new ApiError(404, "Invitation not found.");
    if (!canManageInvitation(group, invitation, req.user._id)) {
        throw new ApiError(403, "Only the inviter or group owner can resend this invitation.");
    }
    if (!["pending", "expired"].includes(invitation.status)) {
        throw new ApiError(409, "Only pending or expired invitations can be resent.");
    }
    const competingPending = await GroupInvitation.findOne({
        _id: { $ne: invitation._id },
        groupId: group._id,
        email: invitation.email,
        status: "pending",
        expiresAt: { $gt: new Date() }
    });
    if (competingPending) {
        throw new ApiError(409, "A newer pending invitation already exists for this email.");
    }

    const token = createRawToken();
    invitation.tokenHash = hashToken(token);
    invitation.status = "pending";
    invitation.expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    invitation.resendCount += 1;
    try {
        await invitation.save();
    } catch (error) {
        if (error.code === 11000) {
            throw new ApiError(409, "A newer pending invitation already exists for this email.");
        }
        throw error;
    }

    const recipient = invitation.inviteeUserId
        ? await User.findById(invitation.inviteeUserId).select("_id email name")
        : await User.findOne({ email: invitation.email }).select("_id email name");
    if (recipient && !invitation.inviteeUserId) invitation.inviteeUserId = recipient._id;
    const inviteUrl = invitationUrl(token);
    let emailStatus = "sent";
    try {
        await sendInvitationEmail({
            to: invitation.email,
            recipientName: recipient?.name || "there",
            inviterName: req.user.name || "A LedgerLoop member",
            groupName: group.name,
            inviteUrl,
            expiresAt: invitation.expiresAt
        });
        invitation.emailStatus = "sent";
        invitation.emailSentAt = new Date();
        invitation.emailLastError = null;
    } catch (error) {
        emailStatus = "failed";
        invitation.emailStatus = "failed";
        invitation.emailLastError = String(error.message || "Email delivery failed.").slice(0, 300);
    }
    await invitation.save();
    await recordGroupActivity({
        groupId: group._id,
        type: "member.invitation_resent",
        actorId: req.user._id,
        actorName: req.user.name,
        entityType: "invitation",
        entityId: invitation._id,
        details: {
            inviteeName: recipient?.name || null,
            channel: "email",
            emailStatus,
            resendCount: invitation.resendCount
        }
    });
    if (recipient) {
        await safelyCreateInvitationNotification({
            userId: recipient._id,
            invitationId: invitation._id,
            groupId: group._id,
            groupName: group.name,
            inviterName: req.user.name || "A group member",
            emailStatus,
            refresh: true
        });
    }

    res.json({
        success: true,
        data: {
            invitation: invitationResponse(invitation),
            inviteUrl,
            delivery: { inApp: Boolean(recipient), email: emailStatus }
        }
    });
});

const revokeInvitation = asyncHandler(async (req, res) => {
    const { groupId, invitationId } = req.params;
    if (!mongoose.isValidObjectId(invitationId)) throw new ApiError(400, "Invalid invitation ID.");
    const group = await loadGroupForMember(groupId, req.user._id);
    const invitation = await GroupInvitation.findOne({ _id: invitationId, groupId: group._id });
    if (!invitation) throw new ApiError(404, "Invitation not found.");
    if (!canManageInvitation(group, invitation, req.user._id)) {
        throw new ApiError(403, "Only the inviter or group owner can revoke this invitation.");
    }
    if (invitation.status !== "pending") throw new ApiError(409, "Only pending invitations can be revoked.");

    invitation.status = "revoked";
    invitation.revokedBy = req.user._id;
    invitation.revokedAt = new Date();
    await invitation.save();
    await recordGroupActivity({
        groupId: group._id,
        type: "member.invitation_revoked",
        actorId: req.user._id,
        actorName: req.user.name,
        entityType: "invitation",
        entityId: invitation._id,
        details: { channel: "email" }
    });
    await Notification.updateOne(
        { dedupeKey: `group-invitation:${String(invitation._id)}` },
        { $set: { readAt: new Date() } }
    );

    res.json({ success: true, data: { invitation: invitationResponse(invitation) } });
});


const listMyInvitations = asyncHandler(async (req, res) => {
    const email = String(req.user.email || "").trim().toLowerCase();
    const now = new Date();

    // Resolve expired rows first so the inbox never advertises an expired link.
    await GroupInvitation.updateMany(
        {
            status: "pending",
            expiresAt: { $lte: now },
            $or: [
                { inviteeUserId: req.user._id },
                { inviteeUserId: null, email }
            ]
        },
        { $set: { status: "expired" } }
    );

    const invitations = await GroupInvitation.find({
        status: "pending",
        expiresAt: { $gt: now },
        $or: [
            { inviteeUserId: req.user._id },
            { inviteeUserId: null, email }
        ]
    })
        .select("-tokenHash -emailLastError")
        .sort({ createdAt: -1 })
        .limit(50)
        .populate("groupId", "name createdBy")
        .populate("invitedBy", "name email");

    // Invitations sent before an account existed become in-app notifications
    // the first time the matching email signs in after registration.
    await Promise.all(invitations.map((invitation) => safelyCreateInvitationNotification({
        userId: req.user._id,
        invitationId: invitation._id,
        groupId: invitation.groupId?._id || invitation.groupId,
        groupName: invitation.groupId?.name || "a group",
        inviterName: invitation.invitedBy?.name || "A group member",
        emailStatus: invitation.emailStatus === "sent" ? "sent" : invitation.emailStatus === "failed" ? "failed" : "not_requested"
    })));

    res.json({ success: true, data: { invitations } });
});

const acceptMyInvitation = asyncHandler(async (req, res) => {
    const { invitationId } = req.params;
    if (!mongoose.isValidObjectId(invitationId)) throw new ApiError(400, "Invalid invitation ID.");

    const session = await mongoose.startSession();
    let acceptedGroupId;
    let acceptedInvitationId;
    try {
        await session.withTransaction(async () => {
            const invitation = await GroupInvitation.findOne({
                _id: invitationId,
                status: "pending"
            }).session(session);
            if (!invitation) throw new ApiError(404, "Pending invitation not found.");
            if (invitation.expiresAt <= new Date()) throw new ApiError(410, "This invitation has expired.");
            assertInviteeEmail(invitation, req.user);

            const group = await Group.findById(invitation.groupId).session(session);
            if (!group) throw new ApiError(404, "The group for this invitation no longer exists.");

            const existingMembership = group.members.find((member) =>
                String(member.userId) === String(req.user._id)
            );
            const activeMemberCount = group.members.filter((member) => member.membershipStatus !== "inactive").length;
            if (!existingMembership && activeMemberCount >= 50) {
                throw new ApiError(409, "This group has reached its 50-member limit.");
            }
            if (existingMembership && existingMembership.membershipStatus !== "inactive") {
                throw new ApiError(409, "You are already a member of this group.");
            }

            if (existingMembership) {
                existingMembership.membershipStatus = "active";
                existingMembership.joinedAt = new Date();
                existingMembership.rejoinedAt = new Date();
                existingMembership.role = "member";
            } else {
                group.members.push({ userId: req.user._id, role: "member", membershipStatus: "active" });
            }

            group.ledgerVersion += 1;
            await group.save({ session });

            invitation.status = "accepted";
            invitation.acceptedBy = req.user._id;
            invitation.acceptedAt = new Date();
            await invitation.save({ session });

            await recordGroupActivity({
                groupId: group._id,
                type: "member.joined",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: req.user._id,
                details: { memberName: req.user.name, joinedVia: "email_invitation" },
                session
            });

            acceptedGroupId = group._id;
            acceptedInvitationId = invitation._id;
        });
    } finally {
        await session.endSession();
    }

    const [group, invitation] = await Promise.all([
        Group.findById(acceptedGroupId)
            .populate("createdBy", "name email")
            .populate("members.userId", "name email"),
        GroupInvitation.findById(acceptedInvitationId).select("-tokenHash -emailLastError")
    ]);

    await Notification.updateOne(
        { dedupeKey: `group-invitation:${String(acceptedInvitationId)}` },
        { $set: { readAt: new Date() } }
    );
    res.json({ success: true, data: { invitation, group } });
});

const declineMyInvitation = asyncHandler(async (req, res) => {
    const { invitationId } = req.params;
    if (!mongoose.isValidObjectId(invitationId)) throw new ApiError(400, "Invalid invitation ID.");

    const invitation = await GroupInvitation.findOne({
        _id: invitationId,
        status: "pending"
    });
    if (!invitation) throw new ApiError(404, "Pending invitation not found.");
    if (invitation.expiresAt <= new Date()) throw new ApiError(410, "This invitation has expired.");
    assertInviteeEmail(invitation, req.user);

    const updated = await GroupInvitation.findOneAndUpdate(
        { _id: invitation._id, status: "pending", expiresAt: { $gt: new Date() } },
        { $set: { status: "declined", declinedAt: new Date() } },
        { new: true }
    ).select("-tokenHash -emailLastError");
    if (!updated) throw new ApiError(409, "This invitation is no longer pending.");
    await recordGroupActivity({
        groupId: updated.groupId,
        type: "member.invitation_declined",
        actorId: req.user._id,
        actorName: req.user.name,
        entityType: "invitation",
        entityId: updated._id,
        details: { channel: "email" }
    });
    await Notification.updateOne(
        { dedupeKey: `group-invitation:${String(updated._id)}` },
        { $set: { readAt: new Date() } }
    );

    res.json({ success: true, data: { invitation: updated } });
});

const previewInvitation = asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new ApiError(404, "Invitation not found.");

    const invitation = await GroupInvitation.findOne({ tokenHash: hashToken(token) })
        .populate("groupId", "name createdBy")
        .populate("invitedBy", "name");
    if (!invitation) throw new ApiError(404, "Invitation not found or link is no longer valid.");

    if (invitation.status === "pending" && invitation.expiresAt <= new Date()) {
        invitation.status = "expired";
        await invitation.save();
    }

    res.json({
        success: true,
        data: {
            invitation: {
                status: invitation.status,
                email: maskEmail(invitation.email),
                group: invitation.groupId ? { _id: invitation.groupId._id, name: invitation.groupId.name } : null,
                invitedBy: invitation.invitedBy ? { name: invitation.invitedBy.name } : null,
                expiresAt: invitation.expiresAt
            }
        }
    });
});

async function getActionableInvitation(token, session = null) {
    const tokenHash = hashToken(String(token || ""));
    let query = GroupInvitation.findOne({ tokenHash }).select("+tokenHash");
    if (session) query = query.session(session);
    const invitation = await query;
    if (!invitation) throw new ApiError(404, "Invitation not found or link is no longer valid.");
    if (invitation.status !== "pending") throw new ApiError(409, `This invitation is ${invitation.status}.`);
    if (invitation.expiresAt <= new Date()) throw new ApiError(410, "This invitation has expired.");
    return invitation;
}

function assertInviteeEmail(invitation, user) {
    // Existing accounts are bound to their user ID. Invitations created before
    // registration are matched to the account email when the recipient signs up.
    if (invitation.inviteeUserId) {
        if (String(invitation.inviteeUserId) !== String(user._id)) {
            throw new ApiError(403, "This invitation belongs to a different LedgerLoop account.");
        }
        return;
    }
    if (String(invitation.email).toLowerCase() !== String(user.email).toLowerCase()) {
        throw new ApiError(403, "Sign in with the email address this invitation was sent to.");
    }
}

const acceptInvitation = asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new ApiError(404, "Invitation not found.");

    const session = await mongoose.startSession();
    let acceptedGroupId;
    let acceptedInvitationId;
    try {
        await session.withTransaction(async () => {
            const invitation = await getActionableInvitation(token, session);
            assertInviteeEmail(invitation, req.user);

            const group = await Group.findById(invitation.groupId).session(session);
            if (!group) throw new ApiError(404, "The group for this invitation no longer exists.");

            const existingMembership = group.members.find((member) =>
                String(member.userId) === String(req.user._id)
            );
            const activeMemberCount = group.members.filter((member) => member.membershipStatus !== "inactive").length;
            if (!existingMembership && activeMemberCount >= 50) {
                throw new ApiError(409, "This group has reached its 50-member limit.");
            }
            if (existingMembership && existingMembership.membershipStatus !== "inactive") {
                throw new ApiError(409, "You are already a member of this group.");
            }

            if (existingMembership) {
                existingMembership.membershipStatus = "active";
                existingMembership.joinedAt = new Date();
                existingMembership.rejoinedAt = new Date();
                // Preserve the previous removedAt/removedBy audit metadata.
                existingMembership.role = "member";
            } else {
                group.members.push({ userId: req.user._id, role: "member", membershipStatus: "active" });
            }

            // Membership changes share the same group-level serialization record
            // used by expense/settlement transactions.
            group.ledgerVersion += 1;
            await group.save({ session });

            invitation.status = "accepted";
            invitation.acceptedBy = req.user._id;
            invitation.acceptedAt = new Date();
            await invitation.save({ session });

            await recordGroupActivity({
                groupId: group._id,
                type: "member.joined",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: req.user._id,
                details: { memberName: req.user.name, joinedVia: "email_invitation" },
                session
            });

            acceptedGroupId = group._id;
            acceptedInvitationId = invitation._id;
        });
    } finally {
        await session.endSession();
    }

    const [group, invitation] = await Promise.all([
        Group.findById(acceptedGroupId)
            .populate("createdBy", "name email")
            .populate("members.userId", "name email"),
        GroupInvitation.findById(acceptedInvitationId).select("-tokenHash -emailLastError")
    ]);

    await Notification.updateOne(
        { dedupeKey: `group-invitation:${String(acceptedInvitationId)}` },
        { $set: { readAt: new Date() } }
    );
    res.json({ success: true, data: { invitation, group } });
});

const declineInvitation = asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new ApiError(404, "Invitation not found.");

    const session = await mongoose.startSession();
    let updated;
    try {
        await session.withTransaction(async () => {
            const invitation = await getActionableInvitation(token, session);
            assertInviteeEmail(invitation, req.user);

            updated = await GroupInvitation.findOneAndUpdate(
                { _id: invitation._id, status: "pending", expiresAt: { $gt: new Date() } },
                { $set: { status: "declined", declinedAt: new Date() } },
                { new: true, session }
            ).select("-tokenHash -emailLastError");

            if (!updated) throw new ApiError(409, "This invitation is no longer pending.");

            await recordGroupActivity({
                groupId: updated.groupId,
                type: "member.invitation_declined",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "invitation",
                entityId: updated._id,
                details: { channel: "invite_link" },
                session
            });
        });
    } finally {
        await session.endSession();
    }

    await Notification.updateOne(
        { dedupeKey: `group-invitation:${String(updated._id)}` },
        { $set: { readAt: new Date() } }
    );
    res.json({ success: true, data: { invitation: updated } });
});


function groupJoinUrl(token) {
    const origin = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
        .split(",")[0]
        .trim()
        .replace(/\/$/, "");
    return `${origin}/join/${encodeURIComponent(token)}`;
}

const createGroupJoinLink = asyncHandler(async (req, res) => {
    const session = await mongoose.startSession();
    let created;
    let rawToken;
    try {
        await session.withTransaction(async () => {
            // Any active group member can generate a share link. Generating a
            // new link still rotates the group's previous active link.
            const group = await loadGroupForMember(req.params.groupId, req.user._id, session);
            const activeMembers = group.members.filter((member) => member.membershipStatus !== "inactive").length;
            const remainingSeats = 50 - activeMembers;
            if (remainingSeats <= 0) throw new ApiError(409, "This group has reached its 50-member limit.");

            // Only one active share link exists per group. Generating another
            // rotates the previous one and immediately invalidates its token.
            await GroupJoinLink.updateMany(
                { groupId: group._id, status: "active" },
                { $set: { status: "revoked", revokedBy: req.user._id, revokedAt: new Date() } },
                { session }
            );

            rawToken = createRawToken();
            const [link] = await GroupJoinLink.create([{
                groupId: group._id,
                createdBy: req.user._id,
                tokenHash: hashToken(rawToken),
                status: "active",
                expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
                maxUses: Math.min(50, remainingSeats),
                usesCount: 0
            }], { session });
            await recordGroupActivity({
                groupId: group._id,
                type: "join_link.created",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "join_link",
                entityId: link._id,
                details: { expiresAt: link.expiresAt, maxUses: link.maxUses },
                session
            });
            created = link;
        });
    } finally {
        await session.endSession();
    }

    const publicLink = created.toPublicObject();
    res.status(201).json({
        success: true,
        data: {
            joinLink: publicLink,
            joinUrl: groupJoinUrl(rawToken)
        }
    });
});

const revokeGroupJoinLink = asyncHandler(async (req, res) => {
    const { groupId, joinLinkId } = req.params;
    if (!mongoose.isValidObjectId(joinLinkId)) throw new ApiError(400, "Invalid join link ID.");
    const group = await loadGroupForMember(groupId, req.user._id);
    const link = await GroupJoinLink.findOne({ _id: joinLinkId, groupId: group._id });
    if (!link) throw new ApiError(404, "Group join link not found.");
    const isGroupOwner = String(group.createdBy) === String(req.user._id);
    const isLinkCreator = String(link.createdBy) === String(req.user._id);
    if (!isGroupOwner && !isLinkCreator) {
        throw new ApiError(403, "Only the link creator or group owner can revoke this join link.");
    }
    if (link.status !== "active") throw new ApiError(409, `This join link is already ${link.status}.`);

    link.status = "revoked";
    link.revokedBy = req.user._id;
    link.revokedAt = new Date();
    await link.save();
    await recordGroupActivity({
        groupId: group._id,
        type: "join_link.revoked",
        actorId: req.user._id,
        actorName: req.user.name,
        entityType: "join_link",
        entityId: link._id,
        details: {}
    });

    res.json({ success: true, data: { joinLink: link.toPublicObject() } });
});

const previewGroupJoinLink = asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new ApiError(404, "Join link not found.");

    const link = await GroupJoinLink.findOne({ tokenHash: hashToken(token) })
        .populate("groupId", "name createdBy")
        .populate("createdBy", "name");
    if (!link) throw new ApiError(404, "Join link not found or no longer valid.");

    if (link.status === "active" && link.expiresAt <= new Date()) {
        link.status = "expired";
        await link.save();
    }
    if (link.status === "active" && link.usesCount >= link.maxUses) {
        link.status = "exhausted";
        await link.save();
    }

    res.json({
        success: true,
        data: {
            joinLink: {
                status: link.status,
                group: link.groupId ? { _id: link.groupId._id, name: link.groupId.name } : null,
                createdBy: link.createdBy ? { name: link.createdBy.name } : null,
                expiresAt: link.expiresAt,
                usesCount: link.usesCount,
                maxUses: link.maxUses
            }
        }
    });
});

const acceptGroupJoinLink = asyncHandler(async (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new ApiError(404, "Join link not found.");

    const session = await mongoose.startSession();
    let acceptedGroupId;
    let alreadyMember = false;
    let joinLinkId;
    try {
        await session.withTransaction(async () => {
            const link = await GroupJoinLink.findOne({ tokenHash: hashToken(token) }).session(session);
            if (!link) throw new ApiError(404, "Join link not found or no longer valid.");
            if (link.status !== "active") throw new ApiError(409, `This group join link is ${link.status}.`);
            if (link.expiresAt <= new Date()) throw new ApiError(410, "This group join link has expired.");
            if (link.usesCount >= link.maxUses) throw new ApiError(409, "This group join link has reached its usage limit.");

            const group = await Group.findById(link.groupId).session(session);
            if (!group) throw new ApiError(404, "The group for this join link no longer exists.");

            const existingMembership = group.members.find((member) =>
                String(member.userId) === String(req.user._id)
            );
            if (existingMembership && existingMembership.membershipStatus !== "inactive") {
                acceptedGroupId = group._id;
                joinLinkId = link._id;
                alreadyMember = true;
                return;
            }

            const activeMemberCount = group.members.filter((member) => member.membershipStatus !== "inactive").length;
            if (!existingMembership && activeMemberCount >= 50) {
                throw new ApiError(409, "This group has reached its 50-member limit.");
            }

            if (existingMembership) {
                existingMembership.membershipStatus = "active";
                existingMembership.joinedAt = new Date();
                existingMembership.rejoinedAt = new Date();
                existingMembership.role = "member";
            } else {
                group.members.push({ userId: req.user._id, role: "member", membershipStatus: "active" });
            }

            group.ledgerVersion += 1;
            await group.save({ session });

            link.usesCount += 1;
            link.acceptedUsers.push({ userId: req.user._id, acceptedAt: new Date() });
            if (link.usesCount >= link.maxUses) link.status = "exhausted";
            await link.save({ session });

            await recordGroupActivity({
                groupId: group._id,
                type: "member.joined",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "member",
                entityId: req.user._id,
                details: { memberName: req.user.name, joinedVia: "shareable_link" },
                session
            });

            acceptedGroupId = group._id;
            joinLinkId = link._id;
        });
    } finally {
        await session.endSession();
    }

    const group = await Group.findById(acceptedGroupId)
        .populate("createdBy", "name email")
        .populate("members.userId", "name email");

    res.json({
        success: true,
        data: {
            group,
            alreadyMember,
            joinLinkId: String(joinLinkId)
        }
    });
});

module.exports = {
    createInvitation,
    listInvitations,
    resendInvitation,
    revokeInvitation,
    previewInvitation,
    acceptInvitation,
    declineInvitation,
    listMyInvitations,
    acceptMyInvitation,
    declineMyInvitation,
    createGroupJoinLink,
    revokeGroupJoinLink,
    previewGroupJoinLink,
    acceptGroupJoinLink
};
