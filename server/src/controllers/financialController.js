const User = require("../models/User");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { z } = require("zod");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");
const ExpenseReversal = require("../models/ExpenseReversal");
const ExpenseDeletion = require("../models/ExpenseDeletion");
const Group = require("../models/Group");
const Expense = require("../models/Expense");
const Settlement = require("../models/Settlement");
const LedgerEntry = require("../models/LedgerEntry");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const parseWithSchema = require("../utils/validate");
const { assertGroupMember } = require("./groupController");
const {
    splitEqually,
    splitByPercentage,
    splitByCustomAmount,
    createExpenseDeltas
} = require("../utils/splitExpense");
const {
    calculateSettlementPlan,
    createSettlementDeltas
} = require("../utils/settlement");
const { evaluateBudgetThresholdsForUsers } = require("../services/budgetAlertService");
const { recordGroupActivity } = require("../services/groupActivityService");
const {
    buildExpenseListQuery,
    buildExpenseDescriptionSuggestionPipeline
} = require("../utils/expenseListQuery");

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);

const expenseSchema = z.object({
    description: z.string().trim().min(2).max(160),
    totalPaise: z.number().int().positive().refine(Number.isSafeInteger),
    paidBy: objectIdSchema,
    splitType: z.enum(["equal", "percentage", "custom"]),
    category: z.enum(EXPENSE_CATEGORIES).optional(),
    participants: z.array(z.object({
        memberId: objectIdSchema,
        percentageBps: z.number().int().min(0).max(10000).optional(),
        amountPaise: z.number().int().min(0).refine(Number.isSafeInteger).optional()
    }).strict()).min(1).max(50)
}).strict();

const settlementSchema = z.object({
    toMemberId: objectIdSchema,
    amountPaise: z.number().int().positive().refine(Number.isSafeInteger)
}).strict();

const expenseReversalSchema = z.object({
    reason: z.string().trim().min(3).max(300)
}).strict();

const expenseDeletionSchema = z.object({
    reason: z.string().trim().max(300).optional()
}).strict();

const expenseCategorySchema = z.object({
    category: z.enum(EXPENSE_CATEGORIES)
}).strict();

const expenseCorrectionSchema = z.object({
    reason: z.string().trim().min(3).max(300),
    replacement: expenseSchema
}).strict();

function getIdempotencyKey(req) {
    const key = req.get("Idempotency-Key");
    if (!key || key.length < 8 || key.length > 128) {
        throw new ApiError(400,
            "Provide an Idempotency-Key header between 8 and 128 characters.");
    }
    return key;
}

function hashPayload(payload) {
    return crypto.createHash("sha256")
        .update(JSON.stringify(payload))
        .digest("hex");
}

function assertMembersBelongToGroup(group, memberIds) {
    const groupMemberIds = new Set(
        group.members
            .filter((member) => member.membershipStatus !== "inactive")
            .map((member) => String(member.userId))
    );

    for (const memberId of memberIds) {
        if (!groupMemberIds.has(String(memberId))) {
            throw new ApiError(400, `${memberId} is not a member of this group.`);
        }
    }
}

function buildSplits(input) {
    try {
        const participants = input.participants.map((participant) => ({
            ...participant,
            memberId: String(participant.memberId)
        }));

        if (input.splitType === "equal") {
            return splitEqually(input.totalPaise, participants);
        }
        if (input.splitType === "percentage") {
            if (participants.some((participant) => participant.percentageBps === undefined)) {
                throw new Error("Each participant needs percentageBps for percentage splits.");
            }
            return splitByPercentage(input.totalPaise, participants);
        }
        if (participants.some((participant) => participant.amountPaise === undefined)) {
            throw new Error("Each participant needs amountPaise for custom splits.");
        }
        return splitByCustomAmount(input.totalPaise, participants);
    } catch (error) {
        throw new ApiError(400, error.message);
    }
}

async function getBalancesForGroup(group, session = null) {
    let aggregation = LedgerEntry.aggregate([
        { $match: { groupId: group._id } },
        {
            $group: {
                _id: "$memberId",
                balancePaise: { $sum: "$deltaPaise" }
            }
        }
    ]);

    if (session) aggregation = aggregation.session(session);
    const rows = await aggregation;
    const balancesByMember = new Map(
        rows.map((row) => [String(row._id), row.balancePaise])
    );

    const balances = group.members.map((member) => {
        const memberId = String(member.userId);
        const balancePaise = balancesByMember.get(memberId) || 0;

        if (!Number.isSafeInteger(balancePaise)) {
            throw new ApiError(409, "Group balance exceeded safe integer precision.");
        }

        return { memberId, balancePaise };
    });

    const net = balances.reduce((sum, item) => sum + BigInt(item.balancePaise), 0n);
    if (net !== 0n) {
        throw new ApiError(500, "Ledger integrity check failed: group balances do not net to zero.");
    }

    return balances;
}

async function assertGroupAndMember(groupId, userId, session = null) {
    if (!mongoose.isValidObjectId(groupId)) {
        throw new ApiError(400, "Invalid group ID.");
    }

    let query = Group.findById(groupId);
    if (session) query = query.session(session);
    const group = await query;

    if (!group) throw new ApiError(404, "Group not found.");
    assertGroupMember(group, userId);
    return group;
}

const createExpense = asyncHandler(async (req, res) => {

    // Verify group access before processing idempotency.
    const group = await assertGroupAndMember(
        req.params.groupId,
        req.user._id
    );

    const input = parseWithSchema(expenseSchema, req.body);
    const idempotencyKey = getIdempotencyKey(req);

    const requestHash = hashPayload({
        actorId: String(req.user._id),
        input
    });

    const existing = await Expense.findOne({
        groupId: group._id,
        idempotencyKey
    });

    if (existing) {
        if (existing.requestHash !== requestHash) {
            throw new ApiError(
                409,
                "This Idempotency-Key was already used with a different request."
            );
        }

        return res.status(200).json({
            success: true,
            data: { expense: existing },
            idempotentReplay: true
        });
    }

    const splits = buildSplits(input);
    const participantIds = splits.map((split) => split.memberId);
    const allMemberIds = [...participantIds, input.paidBy];
    const session = await mongoose.startSession();
    let createdExpense;

    try {
        await session.withTransaction(async () => {
            const group = await assertGroupAndMember(req.params.groupId, req.user._id, session);
            assertMembersBelongToGroup(group, allMemberIds);

            // This write serializes financial mutations within a group.
            await Group.updateOne(
                { _id: group._id },
                { $inc: { ledgerVersion: 1 } },
                { session }
            );

            const [expense] = await Expense.create([{
                groupId: group._id,
                description: input.description,
                totalPaise: input.totalPaise,
                paidBy: input.paidBy,
                splitType: input.splitType,
                category: input.category || "uncategorized",
                splits: splits.map((split) => ({
                    memberId: new mongoose.Types.ObjectId(split.memberId),
                    amountPaise: split.amountPaise
                })),
                createdBy: req.user._id,
                idempotencyKey,
                requestHash
            }], { session });

            const deltas = createExpenseDeltas(String(input.paidBy), splits);
            const ledgerRows = deltas.map((delta) => ({
                groupId: group._id,
                referenceType: "expense",
                referenceId: expense._id,
                memberId: new mongoose.Types.ObjectId(delta.memberId),
                deltaPaise: delta.deltaPaise
            }));

            if (ledgerRows.length) {
                await LedgerEntry.insertMany(ledgerRows, { session, ordered: true });
            }

            await recordGroupActivity({
                groupId: group._id,
                type: "expense.created",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "expense",
                entityId: expense._id,
                details: {
                    description: expense.description,
                    amountPaise: expense.totalPaise,
                    category: expense.category
                },
                session
            });

            createdExpense = expense;
        });
    } catch (error) {
        if (error.code === 11000) {
            const racedExpense = await Expense.findOne({
                 groupId: group._id,
                 idempotencyKey
    });
            if (racedExpense && racedExpense.requestHash === requestHash) {
                return res.status(200).json({ success: true, data: { expense: racedExpense }, idempotentReplay: true });
            }
        }
        throw error;
    } finally {
        await session.endSession();
    }

    await evaluateBudgetThresholdsForUsers(participantIds);
    res.status(201).json({ success: true, data: { expense: createdExpense } });
});

const listExpenses = asyncHandler(async (req, res) => {
    const group = await assertGroupAndMember(req.params.groupId, req.user._id);
    const allowedMemberIds = group.members.map((member) => member.userId?._id || member.userId);
    const { filter, sort, page, limit } = await buildExpenseListQuery(
        req.query,
        { groupId: group._id },
        allowedMemberIds
    );

    const [expenses, total] = await Promise.all([
        Expense.find(filter)
            .sort(sort)
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("paidBy", "name email")
            .populate("createdBy", "name email")
            .populate("deletedBy", "name email")
            .populate("categoryUpdatedBy", "name email")
            .populate("splits.memberId", "name email")
            .populate("correctsExpense", "description totalPaise status")
            .populate("reversedByExpense", "description totalPaise status"),
        Expense.countDocuments(filter)
    ]);

    res.json({
        success: true,
        data: {
            expenses,
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit),
                hasMore: page * limit < total
            }
        }
    });
});

const listExpenseDescriptionSuggestions = asyncHandler(async (req, res) => {
    const group = await assertGroupAndMember(req.params.groupId, req.user._id);
    const allowedMemberIds = group.members.map((member) => member.userId?._id || member.userId);
    const { filter } = await buildExpenseListQuery(
        { ...req.query, q: "" },
        { groupId: group._id },
        allowedMemberIds
    );
    const pipeline = buildExpenseDescriptionSuggestionPipeline(req.query.q, filter, 12);
    const matches = pipeline.length ? await Expense.aggregate(pipeline) : [];

    res.json({
        success: true,
        data: { suggestions: matches.map((item) => item.description) }
    });
});

const getGroupBalances = asyncHandler(async (req, res) => {
    const group = await assertGroupAndMember(req.params.groupId, req.user._id);
    const balances = await getBalancesForGroup(group);
    const users = await User.find({
        _id: { $in: group.members.map((member) => member.userId) }
    }).select("name email");
    const usersById = new Map(users.map((user) => [String(user._id), user]));

    res.json({
        success: true,
        data: {
            balances: balances.map((balance) => ({
                ...balance,
                user: usersById.get(balance.memberId) || null
            }))
        }
    });
});

const getSettlementSuggestions = asyncHandler(async (req, res) => {
    const group = await assertGroupAndMember(req.params.groupId, req.user._id);
    const balances = await getBalancesForGroup(group);
    const currentUserId = String(req.user._id);

    let optimizedPlan;
    try {
        optimizedPlan = calculateSettlementPlan(balances);
    } catch (error) {
        throw new ApiError(500, `Unable to generate settlement plan: ${error.message}`);
    }

    // Keep the group-wide optimization intact, but only expose transfers
    // that involve the authenticated member. Incoming and outgoing transfers
    // are both relevant to the group-page preview.
    const suggestions = optimizedPlan.filter((item) =>
        String(item.fromMemberId) === currentUserId ||
        String(item.toMemberId) === currentUserId
    );

    // Settle Up is deliberately pay-only: never include transfers owed TO
    // the current user in this collection.
    const paymentsToMake = suggestions.filter((item) =>
        String(item.fromMemberId) === currentUserId
    );

    res.json({
        success: true,
        data: { suggestions, paymentsToMake }
    });
});

const createSettlement = asyncHandler(async (req, res) => {

    // Verify group access before processing idempotency.
    const group = await assertGroupAndMember(
        req.params.groupId,
        req.user._id
    );

    const input = parseWithSchema(settlementSchema, req.body);
    const idempotencyKey = getIdempotencyKey(req);

    const requestHash = hashPayload({
        actorId: String(req.user._id),
        input
    });

    const fromMemberId = String(req.user._id);

    const existing = await Settlement.findOne({
        groupId: group._id,
        idempotencyKey
    });

    if (existing) {
        if (existing.requestHash !== requestHash) {
            throw new ApiError(
                409,
                "This Idempotency-Key was already used with a different request."
            );
        }

        return res.status(200).json({
            success: true,
            data: { settlement: existing },
            idempotentReplay: true
        });
    }

    const session = await mongoose.startSession();
    let createdSettlement;

    try {
        await session.withTransaction(async () => {
            const group = await assertGroupAndMember(req.params.groupId, req.user._id, session);
            assertMembersBelongToGroup(group, [fromMemberId, input.toMemberId]);

            const balances = await getBalancesForGroup(group, session);
            const fromBalance = balances.find((item) => item.memberId === fromMemberId)?.balancePaise || 0;
            const toBalance = balances.find((item) => item.memberId === input.toMemberId)?.balancePaise || 0;

            if (fromBalance >= 0 || toBalance <= 0) {
                throw new ApiError(409, "A settlement must be paid by a debtor to a creditor.");
            }
            if (input.amountPaise > -fromBalance || input.amountPaise > toBalance) {
                throw new ApiError(409, "Settlement amount exceeds one of the members' outstanding balances.");
            }

            // Same per-group serialization point as expense creation.
            await Group.updateOne(
                { _id: group._id },
                { $inc: { ledgerVersion: 1 } },
                { session }
            );

            const [settlement] = await Settlement.create([{
                groupId: group._id,
                fromMemberId: req.user._id,
                toMemberId: new mongoose.Types.ObjectId(input.toMemberId),
                amountPaise: input.amountPaise,
                recordedBy: req.user._id,
                idempotencyKey,
                requestHash
            }], { session });

            const deltas = createSettlementDeltas(
                fromMemberId,
                input.toMemberId,
                input.amountPaise
            );

            await LedgerEntry.insertMany(deltas.map((delta) => ({
                groupId: group._id,
                referenceType: "settlement",
                referenceId: settlement._id,
                memberId: new mongoose.Types.ObjectId(delta.memberId),
                deltaPaise: delta.deltaPaise
            })), { session, ordered: true });

            const settlementUsers = await User.find({
                _id: { $in: [new mongoose.Types.ObjectId(fromMemberId), new mongoose.Types.ObjectId(input.toMemberId)] }
            }).select("_id name").session(session).lean();
            const settlementNames = new Map(settlementUsers.map((user) => [String(user._id), user.name]));
            await recordGroupActivity({
                groupId: group._id,
                type: "settlement.recorded",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "settlement",
                entityId: settlement._id,
                details: {
                    fromMemberName: settlementNames.get(fromMemberId) || "Group member",
                    toMemberName: settlementNames.get(String(input.toMemberId)) || "Group member",
                    amountPaise: settlement.amountPaise
                },
                session
            });

            createdSettlement = settlement;
        });
    } catch (error) {
        if (error.code === 11000) {
            const racedSettlement = await Settlement.findOne({
               groupId: group._id,
               idempotencyKey
    });
            if (racedSettlement && racedSettlement.requestHash === requestHash) {
                return res.status(200).json({ success: true, data: { settlement: racedSettlement }, idempotentReplay: true });
            }
        }
        throw error;
    } finally {
        await session.endSession();
    }

    res.status(201).json({ success: true, data: { settlement: createdSettlement } });
});

const listSettlements = asyncHandler(async (req, res) => {
    const group = await assertGroupAndMember(req.params.groupId, req.user._id);
    const settlements = await Settlement.find({ groupId: group._id })
        .sort({ createdAt: -1, _id: -1 })
        .populate("fromMemberId", "name email")
        .populate("toMemberId", "name email")
        .populate("recordedBy", "name email");

    res.json({ success: true, data: { settlements } });
});


// Expense changes are allowed to the person who recorded the expense,
// the person who paid it, or the group owner. Keep this check on the server;
// frontend visibility is only a convenience, not an authorization boundary.
function canManageExpense(expense, group, userId) {
    const toId = (value) => String(value?._id ?? value ?? "");
    const actorId = toId(userId);

    return [expense.createdBy, expense.paidBy, group.createdBy]
        .some((reference) => toId(reference) === actorId);
}

// Deletion is stricter than correction/reversal: only the payer or group owner.
function canDeleteExpense(expense, group, userId) {
    const toId = (value) => String(value?._id ?? value ?? "");
    const actorId = toId(userId);
    return toId(expense.paidBy) === actorId || toId(group.createdBy) === actorId;
}

const reverseExpense = asyncHandler(async (req, res) => {
    const { groupId, expenseId } = req.params;

    if (!mongoose.isValidObjectId(expenseId)) {
        throw new ApiError(400, "Invalid expense ID.");
    }

    const input = parseWithSchema(expenseReversalSchema, req.body);
    const idempotencyKey = getIdempotencyKey(req);
    const actorId = String(req.user._id);

    // Verify group access before checking idempotency.
    const group = await assertGroupAndMember(groupId, actorId);

    const expense = await Expense.findOne({
        _id: expenseId,
        groupId: group._id
    });

    if (!expense) {
        throw new ApiError(404, "Expense not found.");
    }

    if (!canManageExpense(expense, group, actorId)) {
        throw new ApiError(
            403,
            "Only the expense creator, payer, or group owner can reverse this expense."
        );
    }

    const requestHash = hashPayload({
        actorId,
        expenseId: String(expense._id),
        input
    });

    // Handle an identical retry.
    const existing = await ExpenseReversal.findOne({
        groupId: group._id,
        idempotencyKey
    });

    if (existing) {
        if (existing.requestHash !== requestHash) {
            throw new ApiError(
                409,
                "This Idempotency-Key was already used with a different request."
            );
        }

        return res.status(200).json({
            success: true,
            data: { reversal: existing },
            idempotentReplay: true
        });
    }

    if (expense.status === "reversed") {
        throw new ApiError(409, "This expense has already been reversed.");
    }

    const session = await mongoose.startSession();

    let createdReversal;
    let isReplay = false;

    try {
        await session.withTransaction(async () => {
            const txGroup = await assertGroupAndMember(
                groupId,
                actorId,
                session
            );

            const txExpense = await Expense.findOne({
                _id: expenseId,
                groupId: txGroup._id
            }).session(session);

            if (!txExpense) {
                throw new ApiError(404, "Expense not found.");
            }

            if (!canManageExpense(txExpense, txGroup, actorId)) {
                throw new ApiError(
                    403,
                    "Only the expense creator, payer, or group owner can reverse this expense."
                );
            }

            // Recheck idempotency inside the transaction.
            const sameRequest = await ExpenseReversal.findOne({
                groupId: txGroup._id,
                idempotencyKey
            }).session(session);

            if (sameRequest) {
                if (sameRequest.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }

                createdReversal = sameRequest;
                isReplay = true;
                return;
            }

            // Do not permit a second reversal with another key.
            const priorReversal = await ExpenseReversal.findOne({
                groupId: txGroup._id,
                expenseId: txExpense._id
            }).session(session);

            if (priorReversal || txExpense.status === "reversed") {
                throw new ApiError(409, "This expense has already been reversed.");
            }

            // Read the original immutable ledger entries.
            const originalEntries = await LedgerEntry.find({
                groupId: txGroup._id,
                referenceType: "expense",
                referenceId: txExpense._id
            }).session(session);

            if (originalEntries.length === 0) {
                throw new ApiError(
                    500,
                    "Cannot reverse expense: original ledger entries are missing."
                );
            }

            const originalNet = originalEntries.reduce(
                (sum, entry) => sum + BigInt(entry.deltaPaise),
                0n
            );

            if (originalNet !== 0n) {
                throw new ApiError(
                    500,
                    "Cannot reverse expense: original ledger entries are inconsistent."
                );
            }

            // Serialize all financial mutations within this group.
            await Group.updateOne(
                { _id: txGroup._id },
                { $inc: { ledgerVersion: 1 } },
                { session }
            );

            // Append compensating entries instead of modifying old entries.
            const reversalEntries = originalEntries.map(entry => {
                const reversedDelta = -entry.deltaPaise;

                if (!Number.isSafeInteger(reversedDelta)) {
                    throw new ApiError(409, "Invalid reversal amount.");
                }

                return {
                    groupId: txGroup._id,
                    referenceType: "expense_reversal",
                    referenceId: txExpense._id,
                    memberId: entry.memberId,
                    deltaPaise: reversedDelta
                };
            });

            const reversalNet = reversalEntries.reduce(
                (sum, entry) => sum + BigInt(entry.deltaPaise),
                0n
            );

            if (reversalNet !== 0n) {
                throw new ApiError(500, "Reversal entries failed reconciliation.");
            }

            const [reversal] = await ExpenseReversal.create([{
                groupId: txGroup._id,
                expenseId: txExpense._id,
                reversedBy: req.user._id,
                reason: input.reason,
                idempotencyKey,
                requestHash
            }], { session });

            const updatedExpense = await Expense.findOneAndUpdate(
                {
                    _id: txExpense._id,
                    groupId: txGroup._id,
                    status: { $ne: "reversed" }
                },
                {
                    $set: {
                        status: "reversed",
                        reversedAt: new Date(),
                        reversedBy: req.user._id,
                        reversalReason: input.reason
                    }
                },
                { new: true, session }
            );

            if (!updatedExpense) {
                throw new ApiError(409, "Expense was already reversed.");
            }

            await LedgerEntry.insertMany(
                reversalEntries,
                { session, ordered: true }
            );

            await recordGroupActivity({
                groupId: txGroup._id,
                type: "expense.reversed",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "expense",
                entityId: txExpense._id,
                details: {
                    description: txExpense.description,
                    amountPaise: txExpense.totalPaise,
                    reason: input.reason
                },
                session
            });

            createdReversal = reversal;
        });

    } catch (error) {
        // Resolve races using the unique database indexes.
        if (error.code === 11000) {
            const existingByKey = await ExpenseReversal.findOne({
                groupId: group._id,
                idempotencyKey
            });

            if (existingByKey) {
                if (existingByKey.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }

                return res.status(200).json({
                    success: true,
                    data: { reversal: existingByKey },
                    idempotentReplay: true
                });
            }

            const existingByExpense = await ExpenseReversal.findOne({
                groupId: group._id,
                expenseId: expense._id
            });

            if (existingByExpense) {
                throw new ApiError(409, "This expense has already been reversed.");
            }
        }

        throw error;

    } finally {
        await session.endSession();
    }

    res.status(isReplay ? 200 : 201).json({
        success: true,
        data: { reversal: createdReversal },
        ...(isReplay ? { idempotentReplay: true } : {})
    });
});


// Soft-delete an active expense using compensating ledger entries. The source
// expense and its original ledger rows remain immutable for audit/history.
const deleteExpense = asyncHandler(async (req, res) => {
    const { groupId, expenseId } = req.params;
    const actorId = String(req.user._id);

    if (!mongoose.isValidObjectId(expenseId)) {
        throw new ApiError(400, "Invalid expense ID.");
    }

    const input = parseWithSchema(expenseDeletionSchema, req.body || {});
    const idempotencyKey = getIdempotencyKey(req);
    const reason = input.reason || null;
    const requestHash = hashPayload({ actorId, expenseId: String(expenseId), reason });

    const group = await assertGroupAndMember(groupId, actorId);
    const expense = await Expense.findOne({ _id: expenseId, groupId: group._id });
    if (!expense) throw new ApiError(404, "Expense not found.");

    if (!canDeleteExpense(expense, group, actorId)) {
        throw new ApiError(403, "Only the person who paid or the group owner can delete this expense.");
    }

    // Resolve an identical retry before checking status, since successful deletion
    // changes the expense status to deleted.
    const existingByKey = await ExpenseDeletion.findOne({ groupId: group._id, idempotencyKey });
    if (existingByKey) {
        if (existingByKey.requestHash !== requestHash) {
            throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        }
        return res.status(200).json({
            success: true,
            data: { deletion: existingByKey },
            idempotentReplay: true
        });
    }

    const priorDeletion = await ExpenseDeletion.findOne({ groupId: group._id, expenseId: expense._id });
    if (priorDeletion || expense.status === "deleted") {
        throw new ApiError(409, "This expense has already been deleted.");
    }
    if (expense.status && expense.status !== "active") {
        throw new ApiError(409, "Only active expenses can be deleted. Reversed or corrected expenses cannot be deleted.");
    }

    const session = await mongoose.startSession();
    let createdDeletion;
    let isReplay = false;

    try {
        await session.withTransaction(async () => {
            const txGroup = await assertGroupAndMember(groupId, actorId, session);
            const txExpense = await Expense.findOne({ _id: expenseId, groupId: txGroup._id }).session(session);
            if (!txExpense) throw new ApiError(404, "Expense not found.");

            if (!canDeleteExpense(txExpense, txGroup, actorId)) {
                throw new ApiError(403, "Only the person who paid or the group owner can delete this expense.");
            }

            const sameRequest = await ExpenseDeletion.findOne({
                groupId: txGroup._id,
                idempotencyKey
            }).session(session);
            if (sameRequest) {
                if (sameRequest.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }
                createdDeletion = sameRequest;
                isReplay = true;
                return;
            }

            const deletionForExpense = await ExpenseDeletion.findOne({
                groupId: txGroup._id,
                expenseId: txExpense._id
            }).session(session);
            if (deletionForExpense || txExpense.status === "deleted") {
                throw new ApiError(409, "This expense has already been deleted.");
            }
            if (txExpense.status && txExpense.status !== "active") {
                throw new ApiError(409, "Only active expenses can be deleted. Reversed or corrected expenses cannot be deleted.");
            }

            const originalEntries = await LedgerEntry.find({
                groupId: txGroup._id,
                referenceType: "expense",
                referenceId: txExpense._id
            }).session(session);
            if (originalEntries.length === 0) {
                throw new ApiError(500, "Cannot delete expense: original ledger entries are missing.");
            }

            const originalNet = originalEntries.reduce((sum, entry) => sum + BigInt(entry.deltaPaise), 0n);
            if (originalNet !== 0n) {
                throw new ApiError(500, "Cannot delete expense: original ledger entries do not reconcile.");
            }

            // Serialize with all other financial mutations for this group.
            await Group.updateOne(
                { _id: txGroup._id },
                { $inc: { ledgerVersion: 1 } },
                { session }
            );

            const deletionEntries = originalEntries.map((entry) => {
                const deltaPaise = -entry.deltaPaise;
                if (!Number.isSafeInteger(deltaPaise)) {
                    throw new ApiError(409, "Invalid deletion amount.");
                }
                return {
                    groupId: txGroup._id,
                    referenceType: "expense_deletion",
                    referenceId: txExpense._id,
                    memberId: entry.memberId,
                    deltaPaise
                };
            });
            const deletionNet = deletionEntries.reduce((sum, entry) => sum + BigInt(entry.deltaPaise), 0n);
            if (deletionNet !== 0n) {
                throw new ApiError(500, "Deletion entries failed reconciliation.");
            }

            const [deletion] = await ExpenseDeletion.create([{
                groupId: txGroup._id,
                expenseId: txExpense._id,
                deletedBy: req.user._id,
                reason,
                idempotencyKey,
                requestHash
            }], { session });

            const updatedExpense = await Expense.findOneAndUpdate(
                { _id: txExpense._id, groupId: txGroup._id, status: { $in: ["active", null] } },
                {
                    $set: {
                        status: "deleted",
                        deletedAt: new Date(),
                        deletedBy: req.user._id,
                        deletionReason: reason
                    }
                },
                { new: true, session }
            );
            if (!updatedExpense) {
                throw new ApiError(409, "Expense is no longer active and cannot be deleted.");
            }

            await LedgerEntry.insertMany(deletionEntries, { session, ordered: true });

            await recordGroupActivity({
                groupId: txGroup._id,
                type: "expense.deleted",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "expense",
                entityId: txExpense._id,
                details: {
                    description: txExpense.description,
                    amountPaise: txExpense.totalPaise,
                    reason
                },
                session
            });

            createdDeletion = deletion;
        });
    } catch (error) {
        if (error.code === 11000) {
            const racedByKey = await ExpenseDeletion.findOne({ groupId: group._id, idempotencyKey });
            if (racedByKey) {
                if (racedByKey.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }
                return res.status(200).json({
                    success: true,
                    data: { deletion: racedByKey },
                    idempotentReplay: true
                });
            }
            const racedByExpense = await ExpenseDeletion.findOne({ groupId: group._id, expenseId: expense._id });
            if (racedByExpense) throw new ApiError(409, "This expense has already been deleted.");
        }
        throw error;
    } finally {
        await session.endSession();
    }

    return res.status(isReplay ? 200 : 201).json({
        success: true,
        data: { deletion: createdDeletion },
        ...(isReplay ? { idempotentReplay: true } : {})
    });
});


// Atomically reverse an existing expense and create its corrected replacement.
// The original expense and all prior ledger entries remain in the audit history.
const correctExpense = asyncHandler(async (req, res) => {
    const { groupId, expenseId } = req.params;
    const actorId = String(req.user._id);

    if (!mongoose.isValidObjectId(expenseId)) {
        throw new ApiError(400, "Invalid expense ID.");
    }

    const input = parseWithSchema(expenseCorrectionSchema, req.body);
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({
        actorId,
        expenseId: String(expenseId),
        input
    });

    // Check access and correction authority before exposing idempotency results.
    const group = await assertGroupAndMember(groupId, actorId);
    const originalExpense = await Expense.findOne({
        _id: expenseId,
        groupId: group._id
    });

    if (!originalExpense) {
        throw new ApiError(404, "Expense not found.");
    }

    if (!canManageExpense(originalExpense, group, actorId)) {
        throw new ApiError(
            403,
            "Only the expense creator, payer, or group owner can correct this expense."
        );
    }

    // Resolve an identical retry before checking the original status, because
    // a successful correction marks that original expense as reversed.
    const existingByKey = await ExpenseReversal.findOne({
        groupId: group._id,
        idempotencyKey
    });

    if (existingByKey) {
        if (existingByKey.requestHash !== requestHash) {
            throw new ApiError(
                409,
                "This Idempotency-Key was already used with a different request."
            );
        }

        if (!existingByKey.replacementExpenseId) {
            throw new ApiError(
                409,
                "This Idempotency-Key belongs to a reversal, not an expense correction."
            );
        }

        const replacementExpense = await Expense.findOne({
            _id: existingByKey.replacementExpenseId,
            groupId: group._id
        });

        if (!replacementExpense) {
            throw new ApiError(
                500,
                "Correction audit record exists but its replacement expense is missing."
            );
        }

        return res.status(200).json({
            success: true,
            data: {
                reversal: existingByKey,
                replacementExpense
            },
            idempotentReplay: true
        });
    }

    if (originalExpense.status === "reversed") {
        throw new ApiError(409, "This expense has already been reversed or corrected.");
    }

    const replacement = input.replacement;
    const replacementSplits = buildSplits(replacement);
    const replacementMemberIds = [
        replacement.paidBy,
        ...replacementSplits.map((split) => split.memberId)
    ];

    const replacementExpenseKey = `correction-${crypto.createHash("sha256")
        .update(`${String(group._id)}:${String(originalExpense._id)}:${idempotencyKey}`)
        .digest("hex")}`;
    const replacementExpenseHash = hashPayload({
        type: "expense_correction_replacement",
        requestHash
    });

    const session = await mongoose.startSession();
    let createdReversal;
    let createdReplacement;
    let isReplay = false;

    try {
        await session.withTransaction(async () => {
            // Re-read all authorization and business state in the transaction.
            const txGroup = await assertGroupAndMember(groupId, actorId, session);
            const txOriginal = await Expense.findOne({
                _id: expenseId,
                groupId: txGroup._id
            }).session(session);

            if (!txOriginal) {
                throw new ApiError(404, "Expense not found.");
            }

            if (!canManageExpense(txOriginal, txGroup, actorId)) {
                throw new ApiError(
                    403,
                    "Only the expense creator, payer, or group owner can correct this expense."
                );
            }

            // Idempotency must be rechecked inside the transaction as well.
            const sameRequest = await ExpenseReversal.findOne({
                groupId: txGroup._id,
                idempotencyKey
            }).session(session);

            if (sameRequest) {
                if (sameRequest.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }
                if (!sameRequest.replacementExpenseId) {
                    throw new ApiError(409, "This key belongs to a non-correction reversal.");
                }

                const priorReplacement = await Expense.findOne({
                    _id: sameRequest.replacementExpenseId,
                    groupId: txGroup._id
                }).session(session);

                if (!priorReplacement) {
                    throw new ApiError(500, "Corrected replacement expense is missing.");
                }

                createdReversal = sameRequest;
                createdReplacement = priorReplacement;
                isReplay = true;
                return;
            }

            const priorReversal = await ExpenseReversal.findOne({
                groupId: txGroup._id,
                expenseId: txOriginal._id
            }).session(session);

            if (priorReversal || txOriginal.status === "reversed") {
                throw new ApiError(409, "This expense has already been reversed or corrected.");
            }

            assertMembersBelongToGroup(txGroup, replacementMemberIds);

            // Verify that the source entries exist and reconcile before reversing.
            const originalEntries = await LedgerEntry.find({
                groupId: txGroup._id,
                referenceType: "expense",
                referenceId: txOriginal._id
            }).session(session);

            if (originalEntries.length === 0) {
                throw new ApiError(
                    500,
                    "Cannot correct expense: original ledger entries are missing."
                );
            }

            const originalNet = originalEntries.reduce(
                (sum, entry) => sum + BigInt(entry.deltaPaise),
                0n
            );

            if (originalNet !== 0n) {
                throw new ApiError(
                    500,
                    "Cannot correct expense: original ledger entries do not reconcile."
                );
            }

            // This shared group write serializes all ledger mutations in the group.
            await Group.updateOne(
                { _id: txGroup._id },
                { $inc: { ledgerVersion: 1 } },
                { session }
            );

            const [replacementExpense] = await Expense.create([{
                groupId: txGroup._id,
                description: replacement.description,
                totalPaise: replacement.totalPaise,
                paidBy: new mongoose.Types.ObjectId(replacement.paidBy),
                splitType: replacement.splitType,
                category: replacement.category || txOriginal.category || "uncategorized",
                splits: replacementSplits.map((split) => ({
                    memberId: new mongoose.Types.ObjectId(split.memberId),
                    amountPaise: split.amountPaise
                })),
                createdBy: req.user._id,
                idempotencyKey: replacementExpenseKey,
                requestHash: replacementExpenseHash,
                correctsExpense: txOriginal._id
            }], { session });

            const reversalEntries = originalEntries.map((entry) => {
                const deltaPaise = -entry.deltaPaise;
                if (!Number.isSafeInteger(deltaPaise)) {
                    throw new ApiError(409, "Original ledger entry cannot be safely reversed.");
                }
                return {
                    groupId: txGroup._id,
                    referenceType: "expense_reversal",
                    referenceId: txOriginal._id,
                    memberId: entry.memberId,
                    deltaPaise
                };
            });

            const reversalNet = reversalEntries.reduce(
                (sum, entry) => sum + BigInt(entry.deltaPaise),
                0n
            );
            if (reversalNet !== 0n) {
                throw new ApiError(500, "Reversal entries failed reconciliation.");
            }

            const replacementDeltas = createExpenseDeltas(
                String(replacement.paidBy),
                replacementSplits
            );
            const replacementLedgerEntries = replacementDeltas.map((delta) => ({
                groupId: txGroup._id,
                referenceType: "expense",
                referenceId: replacementExpense._id,
                memberId: new mongoose.Types.ObjectId(delta.memberId),
                deltaPaise: delta.deltaPaise
            }));

            const replacementNet = replacementLedgerEntries.reduce(
                (sum, entry) => sum + BigInt(entry.deltaPaise),
                0n
            );
            if (replacementNet !== 0n) {
                throw new ApiError(500, "Replacement expense entries failed reconciliation.");
            }

            const [reversal] = await ExpenseReversal.create([{
                groupId: txGroup._id,
                expenseId: txOriginal._id,
                reversedBy: req.user._id,
                reason: input.reason,
                idempotencyKey,
                requestHash,
                replacementExpenseId: replacementExpense._id
            }], { session });

            const updatedOriginal = await Expense.findOneAndUpdate(
                {
                    _id: txOriginal._id,
                    groupId: txGroup._id,
                    status: { $ne: "reversed" }
                },
                {
                    $set: {
                        status: "reversed",
                        reversedAt: new Date(),
                        reversedBy: req.user._id,
                        reversalReason: input.reason,
                        reversedByExpense: replacementExpense._id
                    }
                },
                { new: true, session }
            );

            if (!updatedOriginal) {
                throw new ApiError(409, "Expense was already reversed or corrected.");
            }

            await LedgerEntry.insertMany(
                [...reversalEntries, ...replacementLedgerEntries],
                { session, ordered: true }
            );

            await recordGroupActivity({
                groupId: txGroup._id,
                type: "expense.corrected",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "expense",
                entityId: txOriginal._id,
                details: {
                    previousDescription: txOriginal.description,
                    previousAmountPaise: txOriginal.totalPaise,
                    description: replacementExpense.description,
                    amountPaise: replacementExpense.totalPaise,
                    reason: input.reason,
                    replacementExpenseId: String(replacementExpense._id)
                },
                session
            });

            createdReversal = reversal;
            createdReplacement = replacementExpense;
        });
    } catch (error) {
        if (error.code === 11000) {
            const racedCorrection = await ExpenseReversal.findOne({
                groupId: group._id,
                idempotencyKey
            });

            if (racedCorrection) {
                if (racedCorrection.requestHash !== requestHash) {
                    throw new ApiError(409, "Idempotency key conflict.");
                }
                if (!racedCorrection.replacementExpenseId) {
                    throw new ApiError(409, "This key belongs to a non-correction reversal.");
                }

                const racedReplacement = await Expense.findOne({
                    _id: racedCorrection.replacementExpenseId,
                    groupId: group._id
                });

                if (racedReplacement) {
                    return res.status(200).json({
                        success: true,
                        data: {
                            reversal: racedCorrection,
                            replacementExpense: racedReplacement
                        },
                        idempotentReplay: true
                    });
                }
            }

            const reversalForExpense = await ExpenseReversal.findOne({
                groupId: group._id,
                expenseId: originalExpense._id
            });
            if (reversalForExpense) {
                throw new ApiError(409, "This expense has already been reversed or corrected.");
            }
        }

        throw error;
    } finally {
        await session.endSession();
    }

    if (!isReplay && createdReplacement) {
        const affectedUserIds = [
            ...originalExpense.splits.map((split) => String(split.memberId)),
            ...replacementSplits.map((split) => String(split.memberId))
        ];
        await evaluateBudgetThresholdsForUsers(affectedUserIds);
    }

    return res.status(isReplay ? 200 : 201).json({
        success: true,
        data: {
            reversal: createdReversal,
            replacementExpense: createdReplacement
        },
        ...(isReplay ? { idempotentReplay: true } : {})
    });
});


// Reclassify an active expense without touching its immutable financial ledger.
const updateExpenseCategory = asyncHandler(async (req, res) => {
    const { groupId, expenseId } = req.params;
    if (!mongoose.isValidObjectId(expenseId)) {
        throw new ApiError(400, "Invalid expense ID.");
    }

    const input = parseWithSchema(expenseCategorySchema, req.body);
    const session = await mongoose.startSession();
    let updatedExpense;
    let previousCategory = "uncategorized";

    try {
        await session.withTransaction(async () => {
            const group = await assertGroupAndMember(groupId, req.user._id, session);
            const expense = await Expense.findOne({ _id: expenseId, groupId: group._id }).session(session);
            if (!expense) throw new ApiError(404, "Expense not found.");
            if (!canManageExpense(expense, group, req.user._id)) {
                throw new ApiError(403, "Only the expense creator, payer, or group owner can change its category.");
            }
            if (expense.status && expense.status !== "active") {
                throw new ApiError(409, "Only active expenses can be reclassified.");
            }

            previousCategory = expense.category || "uncategorized";
            if (previousCategory === input.category) {
                updatedExpense = expense;
                return;
            }

            updatedExpense = await Expense.findOneAndUpdate(
                { _id: expense._id, groupId: group._id, status: { $in: ["active", null] } },
                {
                    $set: {
                        category: input.category,
                        categoryUpdatedAt: new Date(),
                        categoryUpdatedBy: req.user._id
                    }
                },
                { new: true, session }
            );

            if (!updatedExpense) {
                throw new ApiError(409, "This expense is no longer active and cannot be reclassified.");
            }

            await recordGroupActivity({
                groupId: group._id,
                type: "expense.category_changed",
                actorId: req.user._id,
                actorName: req.user.name,
                entityType: "expense",
                entityId: expense._id,
                details: {
                    description: expense.description,
                    previousCategory,
                    category: input.category
                },
                session
            });
        });
    } finally {
        await session.endSession();
    }

    if (!updatedExpense) throw new ApiError(409, "Expense category could not be updated.");
    updatedExpense = await Expense.findById(updatedExpense._id).populate("categoryUpdatedBy", "name email");

    await evaluateBudgetThresholdsForUsers(
        updatedExpense.splits.map((split) => String(split.memberId))
    );

    res.json({ success: true, data: { expense: updatedExpense } });
});

module.exports = {
    createExpense,
    listExpenses,
    listExpenseDescriptionSuggestions,
    getGroupBalances,
    getSettlementSuggestions,
    createSettlement,
    listSettlements,
    reverseExpense,
    correctExpense,
    deleteExpense,
    updateExpenseCategory
};
