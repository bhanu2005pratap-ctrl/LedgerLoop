const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { z } = require("zod");
const { EXPENSE_CATEGORIES } = require("../constants/expenseCategories");
const DirectPair = require("../models/DirectPair");
const DirectExpense = require("../models/DirectExpense");
const DirectLedgerEntry = require("../models/DirectLedgerEntry");
const DirectSettlement = require("../models/DirectSettlement");
const DirectExpenseReversal = require("../models/DirectExpenseReversal");
const DirectExpenseDeletion = require("../models/DirectExpenseDeletion");
const User = require("../models/User");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const parseWithSchema = require("../utils/validate");
const {
    splitEqually,
    splitByPercentage,
    splitByCustomAmount,
    createExpenseDeltas
} = require("../utils/splitExpense");
const { createSettlementDeltas, calculateSettlementPlan } = require("../utils/settlement");
const { evaluateBudgetThresholdsForUsers } = require("../services/budgetAlertService");
const {
    buildExpenseListQuery,
    buildExpenseDescriptionSuggestionPipeline
} = require("../utils/expenseListQuery");

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);

const participantSchema = z.object({
    memberId: objectIdSchema,
    percentageBps: z.number().int().min(0).max(10000).optional(),
    amountPaise: z.number().int().min(0).refine(Number.isSafeInteger).optional()
}).strict();

const directExpenseSchema = z.object({
    // otherUserId remains accepted for compatibility with existing two-person clients.
    otherUserId: objectIdSchema.optional(),
    participantIds: z.array(objectIdSchema).min(2).max(20).optional(),
    description: z.string().trim().min(2).max(160),
    totalPaise: z.number().int().positive().refine(Number.isSafeInteger),
    paidBy: objectIdSchema,
    splitType: z.enum(["equal", "percentage", "custom"]),
    category: z.enum(EXPENSE_CATEGORIES).optional(),
    participants: z.array(participantSchema).min(2).max(20)
}).strict();

const settlementSchema = z.object({
    amountPaise: z.number().int().positive().refine(Number.isSafeInteger),
    toMemberId: objectIdSchema.optional()
}).strict();
const reversalSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
const deletionSchema = z.object({ reason: z.string().trim().max(300).optional() }).strict();
const categorySchema = z.object({ category: z.enum(EXPENSE_CATEGORIES) }).strict();
const correctionSchema = z.object({
    reason: z.string().trim().min(3).max(300),
    replacement: directExpenseSchema
}).strict();

function idOf(value) {
    return String(value?._id ?? value ?? "");
}

function canonicalObjectId(value) {
    const id = String(value);
    if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "A non-group expense must include valid user IDs.");
    return new mongoose.Types.ObjectId(id).toHexString();
}

function normalizeUserIds(userIds) {
    const rawIds = userIds || [];
    if (!Array.isArray(rawIds) || rawIds.length < 2 || rawIds.length > 20) {
        throw new ApiError(400, "A non-group expense must include 2 to 20 different verified people.");
    }
    // ObjectIds are case-insensitive. Canonicalize before building the ledger key
    // so alternate hex casing can never create a second ledger for the same users.
    const ids = rawIds.map(canonicalObjectId);
    if (new Set(ids).size !== ids.length) {
        throw new ApiError(400, "A non-group expense must include 2 to 20 different verified people.");
    }
    return ids.sort();
}

function canonicalizeExpenseInput(input) {
    return {
        ...input,
        ...(input.otherUserId ? { otherUserId: canonicalObjectId(input.otherUserId) } : {}),
        ...(input.participantIds ? { participantIds: normalizeUserIds(input.participantIds) } : {}),
        paidBy: canonicalObjectId(input.paidBy),
        participants: input.participants.map((participant) => ({
            ...participant,
            memberId: canonicalObjectId(participant.memberId)
        }))
    };
}

function participantSetKey(userIds) {
    return normalizeUserIds(userIds).join(":");
}

function ledgerSlugFor(userIds) {
    return normalizeUserIds(userIds).join(".");
}

function userIdsFromLedgerSlug(slug) {
    if (typeof slug !== "string" || slug.length > 520) throw new ApiError(400, "Invalid non-group ledger.");
    return normalizeUserIds(slug.split("."));
}

function getIdempotencyKey(req) {
    const key = req.get("Idempotency-Key");
    if (!key || key.length < 8 || key.length > 128) {
        throw new ApiError(400, "Provide an Idempotency-Key header between 8 and 128 characters.");
    }
    return key;
}

function hashPayload(payload) {
    return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

async function getVerifiedUsers(userIds, session = null) {
    const ids = normalizeUserIds(userIds);
    let query = User.find({ _id: { $in: ids }, emailVerified: true }).select("_id name");
    if (session) query = query.session(session);
    const users = await query;
    if (users.length !== ids.length) throw new ApiError(404, "One or more verified LedgerLoop users could not be found.");
    const byId = new Map(users.map((user) => [String(user._id), user]));
    return ids.map((id) => byId.get(id));
}

function validateLedgerExpenseInput(input, currentUserId, userIds) {
    const canonicalIds = normalizeUserIds(userIds);
    if (!canonicalIds.includes(String(currentUserId))) {
        throw new ApiError(403, "You must be a participant in a non-group expense.");
    }
    const participantIds = normalizeUserIds(input.participants.map((item) => item.memberId));
    if (participantIds.join(":") !== canonicalIds.join(":")) {
        throw new ApiError(400, "Split participants must exactly match the selected non-group ledger participants.");
    }
    if (!canonicalIds.includes(String(input.paidBy))) {
        throw new ApiError(400, "The payer must be one of the selected participants.");
    }
    if (input.otherUserId && !canonicalIds.includes(String(input.otherUserId))) {
        throw new ApiError(400, "The selected person must be a participant in this expense.");
    }
}

function buildSplits(input) {
    try {
        const participants = input.participants.map((item) => ({
            ...item,
            memberId: String(item.memberId)
        }));
        if (input.splitType === "equal") return splitEqually(input.totalPaise, participants);
        if (input.splitType === "percentage") {
            if (participants.some((item) => item.percentageBps === undefined)) {
                throw new Error("Each person needs a percentage for percentage splits.");
            }
            return splitByPercentage(input.totalPaise, participants);
        }
        if (participants.some((item) => item.amountPaise === undefined)) {
            throw new Error("Enter a custom amount for each person.");
        }
        return splitByCustomAmount(input.totalPaise, participants);
    } catch (error) {
        throw new ApiError(400, error.message);
    }
}

async function ensurePairExists(pairKey, userIds) {
    try {
        await DirectPair.updateOne(
            { _id: pairKey },
            { $setOnInsert: { userIds: userIds.map((id) => new mongoose.Types.ObjectId(String(id))) } },
            { upsert: true }
        );
    } catch (error) {
        // Concurrent first use can race on the deterministic pair _id.
        if (error.code !== 11000) throw error;
    }
}

async function bumpPairLedger(pairKey, userIds, session) {
    await DirectPair.updateOne(
        { _id: pairKey },
        {
            $setOnInsert: { userIds: userIds.map((id) => new mongoose.Types.ObjectId(String(id))) },
            $inc: { ledgerVersion: 1 },
            $set: { lastActivityAt: new Date() }
        },
        { upsert: true, session }
    );
}

async function getPairBalances(pairKey, userIds, session = null) {
    let aggregate = DirectLedgerEntry.aggregate([
        { $match: { pairKey } },
        { $group: { _id: "$memberId", balancePaise: { $sum: "$deltaPaise" } } }
    ]);
    if (session) aggregate = aggregate.session(session);
    const rows = await aggregate;
    const map = new Map(rows.map((row) => [String(row._id), Number(row.balancePaise || 0)]));
    const balances = userIds.map((userId) => ({
        memberId: String(userId),
        balancePaise: map.get(String(userId)) || 0
    }));
    if (balances.some((item) => !Number.isSafeInteger(item.balancePaise))) {
        throw new ApiError(409, "Direct balance exceeded safe currency precision.");
    }
    const net = balances.reduce((sum, item) => sum + BigInt(item.balancePaise), 0n);
    if (net !== 0n) throw new ApiError(500, "Direct ledger integrity check failed: pair balances do not net to zero.");
    return balances;
}

function oppositeLedgerRows(originalRows, pairKey, referenceType, referenceId) {
    return originalRows.map((row) => ({
        pairKey,
        referenceType,
        referenceId,
        memberId: row.memberId,
        deltaPaise: -row.deltaPaise
    })).filter((row) => row.deltaPaise !== 0);
}

function canManageDirectExpense(expense, userId) {
    return idOf(expense.createdBy) === String(userId) || idOf(expense.paidBy) === String(userId);
}

async function findLedgerContext(userIds, currentUserId, requireExisting = true) {
    const ids = normalizeUserIds(userIds);
    if (!ids.includes(String(currentUserId))) throw new ApiError(403, "You are not a participant in this non-group ledger.");
    const participants = await getVerifiedUsers(ids);
    const pairKey = participantSetKey(ids);
    const ledger = await DirectPair.findById(pairKey).select("userIds").lean();
    if (!ledger && requireExisting) throw new ApiError(404, "Non-group ledger not found.");
    if (ledger) {
        const storedIds = normalizeUserIds((ledger.userIds || []).map(String));
        if (storedIds.join(":") !== ids.join(":")) throw new ApiError(409, "Non-group ledger participant data is inconsistent.");
    }
    return { pairKey, userIds: ids, participants, other: participants.find((person) => String(person._id) !== String(currentUserId)) };
}

async function findPairAndPerson(otherUserId, currentUserId) {
    if (!mongoose.isValidObjectId(otherUserId) || String(otherUserId) === String(currentUserId)) {
        throw new ApiError(400, "Choose another valid LedgerLoop user.");
    }
    // Legacy pair URLs are also used to preselect a person before the first expense exists.
    return findLedgerContext([currentUserId, otherUserId], currentUserId, false);
}

async function findLedgerForRequest(req) {
    if (req.params.ledgerSlug) {
        return findLedgerContext(userIdsFromLedgerSlug(req.params.ledgerSlug), req.user._id);
    }
    return findPairAndPerson(req.params.otherUserId, req.user._id);
}

const searchPeople = asyncHandler(async (req, res) => {
    const query = String(req.query.q || "").trim().replace(/\s+/g, " ");
    if (query.length < 2) {
        return res.json({ success: true, data: { people: [] } });
    }
    if (query.length > 80) throw new ApiError(400, "Search text must be 80 characters or fewer.");

    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const people = await User.find({
        _id: { $ne: req.user._id },
        emailVerified: true,
        name: { $regex: escaped, $options: "i" }
    }).select("_id name").sort({ name: 1, _id: 1 }).limit(12).lean();

    // Never return email addresses, passwords, verification state, or other account metadata.
    res.json({ success: true, data: { people } });
});

const listDirectPeople = asyncHandler(async (req, res) => {
    const currentUserId = String(req.user._id);
    const ledgers = await DirectPair.find({ userIds: req.user._id })
        .sort({ lastActivityAt: -1, _id: 1 }).lean();
    if (!ledgers.length) return res.json({ success: true, data: { ledgers: [] } });

    const allIds = [...new Set(ledgers.flatMap((ledger) => ledger.userIds.map(String)))];
    const [users, ledgerRows] = await Promise.all([
        User.find({ _id: { $in: allIds }, emailVerified: true }).select("_id name").lean(),
        DirectLedgerEntry.aggregate([
            { $match: { pairKey: { $in: ledgers.map((ledger) => ledger._id) } } },
            { $group: { _id: { pairKey: "$pairKey", memberId: "$memberId" }, balancePaise: { $sum: "$deltaPaise" } } }
        ])
    ]);
    const userMap = new Map(users.map((user) => [String(user._id), user]));
    const balanceMap = new Map(ledgerRows.map((row) => [`${row._id.pairKey}:${String(row._id.memberId)}`, Number(row.balancePaise || 0)]));
    const summaries = ledgers.map((ledger) => {
        const participantIds = normalizeUserIds((ledger.userIds || []).map(String));
        if (participantSetKey(participantIds) !== String(ledger._id)) {
            throw new ApiError(409, "Non-group ledger participant data is inconsistent.");
        }
        const participants = participantIds.map((id) => userMap.get(id)).filter(Boolean);
        if (participants.length !== participantIds.length) return null;
        const balances = participantIds.map((memberId) => ({ memberId, balancePaise: balanceMap.get(`${ledger._id}:${memberId}`) || 0 }));
        const net = balances.reduce((sum, item) => sum + BigInt(item.balancePaise), 0n);
        if (net !== 0n || balances.some((item) => !Number.isSafeInteger(item.balancePaise))) {
            throw new ApiError(500, "Non-group ledger integrity check failed.");
        }
        return {
            pairKey: ledger._id,
            ledgerSlug: ledgerSlugFor(participantIds),
            participants,
            balances,
            currentBalancePaise: balances.find((item) => item.memberId === currentUserId)?.balancePaise || 0,
            lastActivityAt: ledger.lastActivityAt
        };
    }).filter(Boolean);
    res.json({ success: true, data: { ledgers: summaries } });
});

const createDirectExpense = asyncHandler(async (req, res) => {
    const input = canonicalizeExpenseInput(parseWithSchema(directExpenseSchema, req.body));
    const currentUserId = String(req.user._id);
    const userIds = normalizeUserIds(input.participantIds || [currentUserId, input.otherUserId].filter(Boolean));
    validateLedgerExpenseInput(input, currentUserId, userIds);
    const participants = await getVerifiedUsers(userIds);
    const pairKey = participantSetKey(userIds);
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({ actorId: currentUserId, input: { ...input, participantIds: userIds } });

    const existing = await DirectExpense.findOne({ pairKey, idempotencyKey });
    if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        return res.status(200).json({ success: true, data: { expense: existing }, idempotentReplay: true });
    }

    const splits = buildSplits(input);
    await ensurePairExists(pairKey, userIds);
    const session = await mongoose.startSession();
    let createdExpense;
    try {
        await session.withTransaction(async () => {
            await getVerifiedUsers(userIds, session);
            await bumpPairLedger(pairKey, userIds, session);
            const [expense] = await DirectExpense.create([{
                pairKey,
                participants: userIds.map((id) => new mongoose.Types.ObjectId(id)),
                description: input.description,
                totalPaise: input.totalPaise,
                paidBy: new mongoose.Types.ObjectId(input.paidBy),
                splitType: input.splitType,
                category: input.category || "uncategorized",
                splits: splits.map((split) => ({ memberId: new mongoose.Types.ObjectId(split.memberId), amountPaise: split.amountPaise })),
                createdBy: req.user._id,
                idempotencyKey,
                requestHash
            }], { session });

            const deltas = createExpenseDeltas(String(input.paidBy), splits);
            if (deltas.length) {
                await DirectLedgerEntry.insertMany(deltas.map((delta) => ({
                    pairKey,
                    referenceType: "expense",
                    referenceId: expense._id,
                    memberId: new mongoose.Types.ObjectId(delta.memberId),
                    deltaPaise: delta.deltaPaise
                })), { session, ordered: true });
            }
            createdExpense = expense;
        });
    } catch (error) {
        if (error.code === 11000) {
            const raced = await DirectExpense.findOne({ pairKey, idempotencyKey });
            if (raced && raced.requestHash === requestHash) {
                return res.status(200).json({ success: true, data: { expense: raced }, idempotentReplay: true });
            }
        }
        throw error;
    } finally {
        await session.endSession();
    }

    await evaluateBudgetThresholdsForUsers(splits.map((split) => split.memberId));
    res.status(201).json({ success: true, data: { expense: createdExpense, participants } });
});

const getDirectPersonActivity = asyncHandler(async (req, res) => {
    const context = await findLedgerForRequest(req);
    const { pairKey, userIds, participants } = context;
    const includeExpenses = String(req.query.includeExpenses || "true").toLowerCase() !== "false";
    const [expenses, settlements, balances] = await Promise.all([
        includeExpenses
            ? DirectExpense.find({ pairKey }).sort({ createdAt: -1, _id: -1 })
                .populate("paidBy", "name")
                .populate("createdBy", "name")
                .populate("splits.memberId", "name")
                .populate("participants", "name")
                .populate("reversedBy", "name")
                .populate("deletedBy", "name")
                .populate("categoryUpdatedBy", "name")
            : Promise.resolve([]),
        DirectSettlement.find({ pairKey }).sort({ createdAt: -1, _id: -1 })
            .populate("fromMemberId", "name")
            .populate("toMemberId", "name")
            .populate("recordedBy", "name"),
        getPairBalances(pairKey, userIds)
    ]);
    const currentBalancePaise = balances.find((item) => item.memberId === String(req.user._id))?.balancePaise || 0;
    const suggestedSettlements = calculateSettlementPlan(balances);
    res.json({
        success: true,
        data: {
            person: participants.length === 2 ? participants.find((person) => String(person._id) !== String(req.user._id)) : null,
            participants,
            ledgerSlug: ledgerSlugFor(userIds),
            pairKey,
            currentBalancePaise,
            balances,
            suggestedSettlements,
            expenses,
            settlements
        }
    });
});

const listDirectExpenses = asyncHandler(async (req, res) => {
    const context = await findLedgerForRequest(req);
    const { pairKey, userIds } = context;
    const { filter, sort, page, limit } = await buildExpenseListQuery(
        req.query,
        { pairKey },
        userIds
    );

    const [expenses, total] = await Promise.all([
        DirectExpense.find(filter)
            .sort(sort)
            .skip((page - 1) * limit)
            .limit(limit)
            .populate("paidBy", "name")
            .populate("createdBy", "name")
            .populate("splits.memberId", "name")
            .populate("participants", "name")
            .populate("reversedBy", "name")
            .populate("deletedBy", "name")
            .populate("categoryUpdatedBy", "name")
            .populate("correctsExpense", "description totalPaise status")
            .populate("reversedByExpense", "description totalPaise status"),
        DirectExpense.countDocuments(filter)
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

const listDirectExpenseDescriptionSuggestions = asyncHandler(async (req, res) => {
    const context = await findLedgerForRequest(req);
    const { pairKey, userIds } = context;
    const { filter } = await buildExpenseListQuery(
        { ...req.query, q: "" },
        { pairKey },
        userIds
    );
    const pipeline = buildExpenseDescriptionSuggestionPipeline(req.query.q, filter, 12);
    const matches = pipeline.length ? await DirectExpense.aggregate(pipeline) : [];

    res.json({
        success: true,
        data: { suggestions: matches.map((item) => item.description) }
    });
});

const createDirectSettlement = asyncHandler(async (req, res) => {
    const input = parseWithSchema(settlementSchema, req.body);
    const currentUserId = String(req.user._id);
    const context = await findLedgerForRequest(req);
    const { pairKey, userIds } = context;
    const legacyOther = context.other;
    const toMemberId = canonicalObjectId(input.toMemberId || (legacyOther && legacyOther._id));
    if (!userIds.includes(toMemberId) || toMemberId === currentUserId) throw new ApiError(400, "Choose a valid participant to receive this payment.");
    const other = context.participants.find((person) => String(person._id) === toMemberId);
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({ actorId: currentUserId, pairKey, toMemberId, input });
    const existing = await DirectSettlement.findOne({ pairKey, idempotencyKey });
    if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        return res.status(200).json({ success: true, data: { settlement: existing }, idempotentReplay: true });
    }

    const session = await mongoose.startSession();
    let createdSettlement;
    try {
        await session.withTransaction(async () => {
            await bumpPairLedger(pairKey, userIds, session);
            const balances = await getPairBalances(pairKey, userIds, session);
            const currentBalance = balances.find((item) => item.memberId === currentUserId)?.balancePaise || 0;
            const recipientBalance = balances.find((item) => item.memberId === toMemberId)?.balancePaise || 0;
            if (currentBalance >= 0 || recipientBalance <= 0) {
                throw new ApiError(409, "You do not currently owe this participant a payment.");
            }
            const plannedSettlement = calculateSettlementPlan(balances).find((item) =>
                item.fromMemberId === currentUserId && item.toMemberId === toMemberId
            );
            if (!plannedSettlement || input.amountPaise > plannedSettlement.amountPaise) {
                throw new ApiError(409, "Payment exceeds the suggested settlement for this participant.");
            }

            const [settlement] = await DirectSettlement.create([{
                pairKey,
                fromMemberId: req.user._id,
                toMemberId: other._id,
                amountPaise: input.amountPaise,
                recordedBy: req.user._id,
                idempotencyKey,
                requestHash
            }], { session });
            const deltas = createSettlementDeltas(currentUserId, toMemberId, input.amountPaise);
            await DirectLedgerEntry.insertMany(deltas.map((delta) => ({
                pairKey,
                referenceType: "settlement",
                referenceId: settlement._id,
                memberId: new mongoose.Types.ObjectId(delta.memberId),
                deltaPaise: delta.deltaPaise
            })), { session, ordered: true });
            createdSettlement = settlement;
        });
    } catch (error) {
        if (error.code === 11000) {
            const raced = await DirectSettlement.findOne({ pairKey, idempotencyKey });
            if (raced && raced.requestHash === requestHash) {
                return res.status(200).json({ success: true, data: { settlement: raced }, idempotentReplay: true });
            }
        }
        throw error;
    } finally {
        await session.endSession();
    }
    res.status(201).json({ success: true, data: { settlement: createdSettlement } });
});

const reverseDirectExpense = asyncHandler(async (req, res) => {
    const currentUserId = String(req.user._id);
    const { other, pairKey, userIds } = await findLedgerForRequest(req);
    if (!mongoose.isValidObjectId(req.params.expenseId)) throw new ApiError(400, "Invalid expense ID.");
    const input = parseWithSchema(reversalSchema, req.body);
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({ actorId: currentUserId, expenseId: req.params.expenseId, input });
    const existing = await DirectExpenseReversal.findOne({ pairKey, idempotencyKey });
    if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        return res.status(200).json({ success: true, data: { reversal: existing }, idempotentReplay: true });
    }

    const session = await mongoose.startSession();
    let reversal;
    try {
        await session.withTransaction(async () => {
            await bumpPairLedger(pairKey, userIds, session);
            const expense = await DirectExpense.findOne({ _id: req.params.expenseId, pairKey }).session(session);
            if (!expense) throw new ApiError(404, "Non-group expense not found.");
            if (!canManageDirectExpense(expense, currentUserId)) throw new ApiError(403, "Only the expense creator or payer can reverse this expense.");
            if (expense.status !== "active") throw new ApiError(409, "Only an active expense can be reversed or corrected.");
            const prior = await DirectExpenseReversal.findOne({ pairKey, expenseId: expense._id }).session(session);
            if (prior) throw new ApiError(409, "This non-group expense has already been reversed or corrected.");
            const originalRows = await DirectLedgerEntry.find({ pairKey, referenceType: "expense", referenceId: expense._id }).session(session);
            const [created] = await DirectExpenseReversal.create([{
                pairKey, expenseId: expense._id, reversedBy: req.user._id,
                reason: input.reason, idempotencyKey, requestHash
            }], { session });
            const undoRows = oppositeLedgerRows(originalRows, pairKey, "expense_reversal", created._id);
            if (undoRows.length) await DirectLedgerEntry.insertMany(undoRows, { session, ordered: true });
            expense.status = "reversed";
            expense.reversedAt = new Date();
            expense.reversedBy = req.user._id;
            expense.reversalReason = input.reason;
            await expense.save({ session });
            reversal = created;
        });
    } finally {
        await session.endSession();
    }
    res.status(201).json({ success: true, data: { reversal } });
});

const deleteDirectExpense = asyncHandler(async (req, res) => {
    const currentUserId = String(req.user._id);
    const { pairKey, userIds } = await findLedgerForRequest(req);
    if (!mongoose.isValidObjectId(req.params.expenseId)) throw new ApiError(400, "Invalid expense ID.");
    const input = parseWithSchema(deletionSchema, req.body || {});
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({ actorId: currentUserId, expenseId: req.params.expenseId, input });
    const existing = await DirectExpenseDeletion.findOne({ pairKey, idempotencyKey });
    if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        return res.status(200).json({ success: true, data: { deletion: existing }, idempotentReplay: true });
    }

    const session = await mongoose.startSession();
    let deletion;
    try {
        await session.withTransaction(async () => {
            await bumpPairLedger(pairKey, userIds, session);
            const expense = await DirectExpense.findOne({ _id: req.params.expenseId, pairKey }).session(session);
            if (!expense) throw new ApiError(404, "Non-group expense not found.");
            if (!canManageDirectExpense(expense, currentUserId)) throw new ApiError(403, "Only the expense creator or payer can delete this non-group expense.");
            if (expense.status !== "active") throw new ApiError(409, "Only active non-group expenses can be deleted.");
            const priorReversal = await DirectExpenseReversal.findOne({ pairKey, expenseId: expense._id }).session(session);
            const priorDeletion = await DirectExpenseDeletion.findOne({ pairKey, expenseId: expense._id }).session(session);
            if (priorReversal || priorDeletion) throw new ApiError(409, "This non-group expense has already been reversed or deleted.");
            const originalRows = await DirectLedgerEntry.find({ pairKey, referenceType: "expense", referenceId: expense._id }).session(session);
            const [created] = await DirectExpenseDeletion.create([{
                pairKey, expenseId: expense._id, deletedBy: req.user._id,
                reason: input.reason || null, idempotencyKey, requestHash
            }], { session });
            const undoRows = oppositeLedgerRows(originalRows, pairKey, "expense_deletion", created._id);
            if (undoRows.length) await DirectLedgerEntry.insertMany(undoRows, { session, ordered: true });
            expense.status = "deleted";
            expense.deletedAt = new Date();
            expense.deletedBy = req.user._id;
            expense.deletionReason = input.reason || null;
            await expense.save({ session });
            deletion = created;
        });
    } finally {
        await session.endSession();
    }
    res.status(201).json({ success: true, data: { deletion } });
});

const correctDirectExpense = asyncHandler(async (req, res) => {
    const currentUserId = String(req.user._id);
    const { other, pairKey, userIds } = await findLedgerForRequest(req);
    if (!mongoose.isValidObjectId(req.params.expenseId)) throw new ApiError(400, "Invalid expense ID.");
    const parsedInput = parseWithSchema(correctionSchema, req.body);
    const input = { ...parsedInput, replacement: canonicalizeExpenseInput(parsedInput.replacement) };
    const replacementUserIds = normalizeUserIds(input.replacement.participantIds || [currentUserId, input.replacement.otherUserId].filter(Boolean));
    if (participantSetKey(replacementUserIds) !== pairKey) throw new ApiError(400, "A correction must keep the same participant set.");
    validateLedgerExpenseInput(input.replacement, currentUserId, userIds);
    const idempotencyKey = getIdempotencyKey(req);
    const requestHash = hashPayload({ actorId: currentUserId, expenseId: req.params.expenseId, input });
    const existing = await DirectExpenseReversal.findOne({ pairKey, idempotencyKey });
    if (existing) {
        if (existing.requestHash !== requestHash) throw new ApiError(409, "This Idempotency-Key was already used with a different request.");
        const replacementExpense = existing.replacementExpenseId
            ? await DirectExpense.findById(existing.replacementExpenseId)
            : null;
        return res.status(200).json({ success: true, data: { reversal: existing, replacementExpense }, idempotentReplay: true });
    }

    const newSplits = buildSplits(input.replacement);
    const session = await mongoose.startSession();
    let reversal;
    let replacementExpense;
    try {
        await session.withTransaction(async () => {
            await bumpPairLedger(pairKey, userIds, session);
            const original = await DirectExpense.findOne({ _id: req.params.expenseId, pairKey }).session(session);
            if (!original) throw new ApiError(404, "Non-group expense not found.");
            if (!canManageDirectExpense(original, currentUserId)) throw new ApiError(403, "Only the expense creator or payer can correct this non-group expense.");
            if (original.status !== "active") throw new ApiError(409, "Only an active non-group expense can be corrected.");
            const prior = await DirectExpenseReversal.findOne({ pairKey, expenseId: original._id }).session(session);
            if (prior) throw new ApiError(409, "This non-group expense has already been reversed or corrected.");
            const originalRows = await DirectLedgerEntry.find({ pairKey, referenceType: "expense", referenceId: original._id }).session(session);
            const internalExpenseKey = `direct-correction-${crypto.randomUUID()}`;
            const [replacement] = await DirectExpense.create([{
                pairKey,
                participants: userIds.map((id) => new mongoose.Types.ObjectId(id)),
                description: input.replacement.description,
                totalPaise: input.replacement.totalPaise,
                paidBy: new mongoose.Types.ObjectId(input.replacement.paidBy),
                splitType: input.replacement.splitType,
                category: input.replacement.category || original.category || "uncategorized",
                splits: newSplits.map((split) => ({ memberId: new mongoose.Types.ObjectId(split.memberId), amountPaise: split.amountPaise })),
                createdBy: req.user._id,
                idempotencyKey: internalExpenseKey,
                requestHash,
                correctsExpense: original._id
            }], { session });
            const [createdReversal] = await DirectExpenseReversal.create([{
                pairKey, expenseId: original._id, reversedBy: req.user._id,
                reason: input.reason, idempotencyKey, requestHash,
                replacementExpenseId: replacement._id
            }], { session });
            const undoRows = oppositeLedgerRows(originalRows, pairKey, "expense_reversal", createdReversal._id);
            if (undoRows.length) await DirectLedgerEntry.insertMany(undoRows, { session, ordered: true });
            const newDeltas = createExpenseDeltas(String(input.replacement.paidBy), newSplits);
            if (newDeltas.length) {
                await DirectLedgerEntry.insertMany(newDeltas.map((delta) => ({
                    pairKey, referenceType: "expense", referenceId: replacement._id,
                    memberId: new mongoose.Types.ObjectId(delta.memberId), deltaPaise: delta.deltaPaise
                })), { session, ordered: true });
            }
            original.status = "reversed";
            original.reversedAt = new Date();
            original.reversedBy = req.user._id;
            original.reversalReason = input.reason;
            original.reversedByExpense = replacement._id;
            await original.save({ session });
            reversal = createdReversal;
            replacementExpense = replacement;
        });
    } finally {
        await session.endSession();
    }
    await evaluateBudgetThresholdsForUsers(userIds);
    res.status(201).json({ success: true, data: { reversal, replacementExpense } });
});

const updateDirectExpenseCategory = asyncHandler(async (req, res) => {
    const currentUserId = String(req.user._id);
    const { pairKey, userIds } = await findLedgerForRequest(req);
    if (!mongoose.isValidObjectId(req.params.expenseId)) throw new ApiError(400, "Invalid expense ID.");
    const input = parseWithSchema(categorySchema, req.body);
    const expense = await DirectExpense.findOne({ _id: req.params.expenseId, pairKey });
    if (!expense) throw new ApiError(404, "Non-group expense not found.");
    if (!canManageDirectExpense(expense, currentUserId)) throw new ApiError(403, "Only the expense creator or payer can change its category.");
    if (expense.status !== "active") throw new ApiError(409, "Only active non-group expenses can be reclassified.");
    expense.category = input.category;
    expense.categoryUpdatedAt = new Date();
    expense.categoryUpdatedBy = req.user._id;
    await expense.save();
    await DirectPair.updateOne({ _id: pairKey }, { $set: { lastActivityAt: new Date() } });
    await evaluateBudgetThresholdsForUsers(userIds);
    res.json({ success: true, data: { expense } });
});

module.exports = {
    searchPeople,
    listDirectPeople,
    createDirectExpense,
    getDirectPersonActivity,
    listDirectExpenses,
    listDirectExpenseDescriptionSuggestions,
    createDirectSettlement,
    reverseDirectExpense,
    deleteDirectExpense,
    correctDirectExpense,
    updateDirectExpenseCategory
};
