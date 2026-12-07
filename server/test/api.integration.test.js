// API integration tests use a real temporary MongoDB replica set so that
// Mongoose transactions are exercised, not mocked.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-integration-test-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const Expense = require("../src/models/Expense");
const ExpenseReversal = require("../src/models/ExpenseReversal");
const LedgerEntry = require("../src/models/LedgerEntry");
const Settlement = require("../src/models/Settlement");
const GroupInvitation = require("../src/models/GroupInvitation");
const GroupJoinLink = require("../src/models/GroupJoinLink");
const GroupActivity = require("../src/models/GroupActivity");
const EmailVerificationToken = require("../src/models/EmailVerificationToken");
const emailService = require("../src/services/emailService");

const sentEmails = [];
emailService.setTransporterForTests({
    async sendMail(message) {
        sentEmails.push(message);
        return { messageId: `integration-${sentEmails.length}` };
    }
});

function getVerificationToken(email) {
    const message = [...sentEmails].reverse().find((item) => item.to === email);
    assert.ok(message, `No verification email was captured for ${email}.`);
    const match = String(message.text || "").match(/#token=([A-Za-z0-9_-]+)/);
    assert.ok(match, "Verification token was not found in the test email.");
    return decodeURIComponent(match[1]);
}

async function verifyEmailAddress(email) {
    const token = getVerificationToken(email);
    return request(app).post("/api/v1/auth/verify-email").send({ token });
}

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });

    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_integration",
        serverSelectionTimeoutMS: 15000
    });

    // Build unique indexes before running requests that depend on them.
    await Promise.all(
        [User, Group, Expense, ExpenseReversal, LedgerEntry, Settlement, GroupInvitation, GroupJoinLink, GroupActivity, EmailVerificationToken]
            .map((model) => model.syncIndexes())
    );
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    sentEmails.length = 0;
    // Keep indexes intact while clearing data between test cases.
    await Promise.all(
        Object.values(mongoose.connection.collections).map((collection) =>
            collection.deleteMany({})
        )
    );
});

async function createUser(name, email) {
    const passwordHash = await bcrypt.hash("Password123!", 4);
    const user = await User.create({ name, email, passwordHash, emailVerified: true, emailVerifiedAt: new Date() });
    const token = jwt.sign(
        { sub: String(user._id) },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
    );
    return { user, token, authorization: `Bearer ${token}` };
}

async function createFixture() {
    const owner = await createUser("Bhanu", "bhanu.integration@example.com");
    const aarav = await createUser("Aarav", "aarav.integration@example.com");
    const rahul = await createUser("Rahul", "rahul.integration@example.com");

    const groupResponse = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", owner.authorization)
        .send({ name: "Integration Trip" });

    assert.equal(groupResponse.status, 201, JSON.stringify(groupResponse.body));
    const groupId = groupResponse.body.data.group._id;
    await Group.updateOne(
        { _id: groupId },
        { $push: { members: { $each: [
            { userId: aarav.user._id, role: "member", membershipStatus: "active" },
            { userId: rahul.user._id, role: "member", membershipStatus: "active" }
        ] } } }
    );

    return {
        owner,
        aarav,
        rahul,
        groupId
    };
}

function expensePayload({ paidBy, members, totalPaise = 90000, splitType = "equal" }) {
    const participants = members.map((user) => ({ memberId: String(user._id) }));
    return {
        description: "Integration dinner",
        totalPaise,
        paidBy: String(paidBy._id),
        splitType,
        participants
    };
}

async function createExpense({ groupId, token, payload, key = "expense-key-0001" }) {
    return request(app)
        .post(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", `Bearer ${token}`)
        .set("Idempotency-Key", key)
        .send(payload);
}

async function readBalances(groupId, token) {
    const response = await request(app)
        .get(`/api/v1/groups/${groupId}/balances`)
        .set("Authorization", `Bearer ${token}`);

    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data.balances.map((item) => ({
        userId: String(item.user._id),
        name: item.user.name,
        balancePaise: item.balancePaise
    }));
}

function assertZeroSum(balances) {
    const sum = balances.reduce((total, item) => total + BigInt(item.balancePaise), 0n);
    assert.equal(sum, 0n, "All member balances must net to zero.");
}

test("health endpoint, email verification, login gating and JWT authentication work", async () => {
    const health = await request(app).get("/api/v1/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.success, true);

    const email = "registration.integration@example.com";
    const registration = await request(app)
        .post("/api/v1/auth/register")
        .send({
            name: "Test User",
            email,
            password: "Password123!",
            returnToPath: "/join/test-join-link-token"
        });

    assert.equal(registration.status, 201, JSON.stringify(registration.body));
    assert.equal(registration.body.data.verificationRequired, true);
    assert.equal(registration.body.data.emailSent, true);
    assert.equal(registration.body.data.email, email);
    assert.equal("token" in registration.body.data, false);
    assert.equal("passwordHash" in registration.body.data, false);

    const storedBeforeVerification = await User.findOne({ email });
    assert.equal(storedBeforeVerification.emailVerified, false);

    const blockedLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "Password123!" });
    assert.equal(blockedLogin.status, 403);
    assert.equal(blockedLogin.body.details.code, "EMAIL_NOT_VERIFIED");

    const verificationToken = getVerificationToken(email);
    const verified = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: verificationToken });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.data.user.email, email);
    assert.equal(verified.body.data.user.emailVerified, true);
    assert.equal(verified.body.data.returnToPath, "/join/test-join-link-token");
    assert.ok(verified.body.data.token);

    const me = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${verified.body.data.token}`);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.email, email);

    const replay = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: verificationToken });
    assert.equal(replay.status, 409);
});


test("resending verification rotates the token and old links cannot be used", async () => {
    const email = "resend.verification@example.com";
    const registration = await request(app)
        .post("/api/v1/auth/register")
        .send({ name: "Resend User", email, password: "Password123!" });
    assert.equal(registration.status, 201);
    const oldToken = getVerificationToken(email);
    const oldHash = require("node:crypto").createHash("sha256").update(oldToken).digest("hex");

    await User.updateOne(
        { email },
        { $set: { emailVerificationLastSentAt: new Date(Date.now() - 61_000) } }
    );
    const resend = await request(app)
        .post("/api/v1/auth/resend-verification")
        .send({ email, returnToPath: "/dashboard" });
    assert.equal(resend.status, 202);
    assert.equal(sentEmails.length, 2);

    const oldRecord = await EmailVerificationToken.findOne({ tokenHash: oldHash });
    assert.equal(oldRecord.status, "revoked");

    const oldAttempt = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: oldToken });
    assert.equal(oldAttempt.status, 400);

    const freshToken = getVerificationToken(email);
    assert.notEqual(freshToken, oldToken);
    const verified = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: freshToken });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
});

test("expired verification links are rejected", async () => {
    const email = "expired.verification@example.com";
    const registration = await request(app)
        .post("/api/v1/auth/register")
        .send({ name: "Expired User", email, password: "Password123!" });
    assert.equal(registration.status, 201);
    const rawToken = getVerificationToken(email);
    const tokenHash = require("node:crypto").createHash("sha256").update(rawToken).digest("hex");
    await EmailVerificationToken.updateOne(
        { tokenHash },
        { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const response = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: rawToken });
    assert.equal(response.status, 410);
    const user = await User.findOne({ email });
    assert.equal(user.emailVerified, false);
});

test("unverified accounts cannot access protected group APIs", async () => {
    const passwordHash = await bcrypt.hash("Password123!", 4);
    const user = await User.create({
        name: "Unverified User",
        email: "unverified.protected@example.com",
        passwordHash,
        emailVerified: false
    });
    const token = jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });

    const response = await request(app)
        .get("/api/v1/groups")
        .set("Authorization", `Bearer ${token}`);
    assert.equal(response.status, 403);
    assert.equal(response.body.details.code, "EMAIL_NOT_VERIFIED");
});

test("equal expense creation, balances, idempotent replay and payload conflict work", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const payload = expensePayload({
        paidBy: owner.user,
        members: [owner.user, aarav.user, rahul.user]
    });

    const created = await createExpense({
        groupId, token: owner.token, payload, key: "equal-expense-key-01"
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.expense.splits.reduce((sum, split) => sum + split.amountPaise, 0), 90000);

    const entriesAfterCreate = await LedgerEntry.countDocuments({ groupId });
    assert.equal(entriesAfterCreate, 3);

    const replay = await createExpense({
        groupId, token: owner.token, payload, key: "equal-expense-key-01"
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(replay.body.data.expense._id, created.body.data.expense._id);
    assert.equal(await LedgerEntry.countDocuments({ groupId }), entriesAfterCreate);

    const conflict = await createExpense({
        groupId,
        token: owner.token,
        payload: { ...payload, description: "Changed payload" },
        key: "equal-expense-key-01"
    });
    assert.equal(conflict.status, 409);

    const balances = await readBalances(groupId, owner.token);
    assertZeroSum(balances);
    const byId = new Map(balances.map((item) => [item.userId, item.balancePaise]));
    assert.equal(byId.get(String(owner.user._id)), 60000);
    assert.equal(byId.get(String(aarav.user._id)), -30000);
    assert.equal(byId.get(String(rahul.user._id)), -30000);
});

test("percentage and custom splits preserve exact paise and reject invalid allocations", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const members = [owner.user, aarav.user, rahul.user];

    const percentagePayload = {
        description: "Percentage allocation",
        totalPaise: 10001,
        paidBy: String(owner.user._id),
        splitType: "percentage",
        participants: [
            { memberId: String(owner.user._id), percentageBps: 3334 },
            { memberId: String(aarav.user._id), percentageBps: 3333 },
            { memberId: String(rahul.user._id), percentageBps: 3333 }
        ]
    };
    const percentage = await createExpense({
        groupId, token: owner.token, payload: percentagePayload, key: "percentage-key-01"
    });
    assert.equal(percentage.status, 201, JSON.stringify(percentage.body));
    assert.equal(percentage.body.data.expense.splits.reduce((sum, split) => sum + split.amountPaise, 0), 10001);

    const customPayload = {
        description: "Custom allocation",
        totalPaise: 15000,
        paidBy: String(owner.user._id),
        splitType: "custom",
        participants: [
            { memberId: String(owner.user._id), amountPaise: 5000 },
            { memberId: String(aarav.user._id), amountPaise: 4000 },
            { memberId: String(rahul.user._id), amountPaise: 6000 }
        ]
    };
    const custom = await createExpense({
        groupId, token: owner.token, payload: customPayload, key: "custom-split-key-01"
    });
    assert.equal(custom.status, 201, JSON.stringify(custom.body));

    const invalidPercentage = await createExpense({
        groupId,
        token: owner.token,
        payload: {
            ...percentagePayload,
            description: "Invalid percentage",
            participants: percentagePayload.participants.map((item) => ({
                ...item,
                percentageBps: item.percentageBps - 1
            }))
        },
        key: "invalid-percent-key"
    });
    assert.equal(invalidPercentage.status, 400);

    const duplicateMember = await createExpense({
        groupId,
        token: owner.token,
        payload: {
            ...customPayload,
            description: "Duplicate member",
            participants: [
                customPayload.participants[0],
                customPayload.participants[1],
                { ...customPayload.participants[1], amountPaise: 6000 }
            ]
        },
        key: "duplicate-member-key"
    });
    assert.equal(duplicateMember.status, 400);

    const invalidBalances = await readBalances(groupId, owner.token);
    assertZeroSum(invalidBalances);
    assert.equal(members.length, 3);
});

test("concurrent settlements cannot overpay a debtor", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const expense = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({
            paidBy: owner.user,
            members: [owner.user, aarav.user, rahul.user]
        }),
        key: "race-expense-key-01"
    });
    assert.equal(expense.status, 201, JSON.stringify(expense.body));

    const settlementRequest = (key) => request(app)
        .post(`/api/v1/groups/${groupId}/settlements`)
        .set("Authorization", `Bearer ${aarav.token}`)
        .set("Idempotency-Key", key)
        .send({ toMemberId: String(owner.user._id), amountPaise: 30000 });

    const outcomes = await Promise.all([
        settlementRequest("race-settlement-key-a"),
        settlementRequest("race-settlement-key-b")
    ]);

    assert.deepEqual(outcomes.map((response) => response.status).sort(), [201, 409]);
    assert.equal(await Settlement.countDocuments({ groupId }), 1);

    const afterRace = await readBalances(groupId, owner.token);
    assertZeroSum(afterRace);
    const aaravBalance = afterRace.find((item) => item.userId === String(aarav.user._id));
    assert.equal(aaravBalance.balancePaise, 0);

    const rahulPayment = await request(app)
        .post(`/api/v1/groups/${groupId}/settlements`)
        .set("Authorization", `Bearer ${rahul.token}`)
        .set("Idempotency-Key", "race-rahul-settlement")
        .send({ toMemberId: String(owner.user._id), amountPaise: 30000 });
    assert.equal(rahulPayment.status, 201, JSON.stringify(rahulPayment.body));

    const finalBalances = await readBalances(groupId, owner.token);
    assertZeroSum(finalBalances);
    assert.ok(finalBalances.every((item) => item.balancePaise === 0));
});

test("expense reversal is auditable and idempotent", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const expense = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({
            paidBy: owner.user,
            members: [owner.user, aarav.user, rahul.user]
        }),
        key: "reverse-source-expense"
    });
    const expenseId = expense.body.data.expense._id;

    const reverseRequest = () => request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${expenseId}/reverse`)
        .set("Authorization", `Bearer ${owner.token}`)
        .set("Idempotency-Key", "expense-reversal-key-01")
        .send({ reason: "Integration test reversal" });

    const reversed = await reverseRequest();
    assert.equal(reversed.status, 201, JSON.stringify(reversed.body));
    const replay = await reverseRequest();
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(replay.body.data.reversal._id, reversed.body.data.reversal._id);

    const secondKey = await request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${expenseId}/reverse`)
        .set("Authorization", `Bearer ${owner.token}`)
        .set("Idempotency-Key", "expense-reversal-key-02")
        .send({ reason: "Second attempt" });
    assert.equal(secondKey.status, 409);

    const storedExpense = await Expense.findById(expenseId);
    assert.equal(storedExpense.status, "reversed");
    assert.equal(await ExpenseReversal.countDocuments({ groupId, expenseId }), 1);
    assert.equal(await LedgerEntry.countDocuments({
        groupId, referenceType: "expense_reversal", referenceId: expenseId
    }), 3);

    const balances = await readBalances(groupId, owner.token);
    assertZeroSum(balances);
    assert.ok(balances.every((item) => item.balancePaise === 0));
});

test("expense correction atomically reverses the source and creates its replacement", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const original = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({
            paidBy: owner.user,
            members: [owner.user, aarav.user, rahul.user]
        }),
        key: "correction-source-expense"
    });
    const originalId = original.body.data.expense._id;

    const body = {
        reason: "Receipt total corrected",
        replacement: {
            description: "Corrected dinner",
            totalPaise: 12000,
            paidBy: String(owner.user._id),
            splitType: "custom",
            participants: [
                { memberId: String(owner.user._id), amountPaise: 4000 },
                { memberId: String(aarav.user._id), amountPaise: 3000 },
                { memberId: String(rahul.user._id), amountPaise: 5000 }
            ]
        }
    };

    const correctionRequest = () => request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${originalId}/correct`)
        .set("Authorization", `Bearer ${owner.token}`)
        .set("Idempotency-Key", "expense-correction-key-01")
        .send(body);

    const corrected = await correctionRequest();
    assert.equal(corrected.status, 201, JSON.stringify(corrected.body));

    const replacementId = corrected.body.data.replacementExpense._id;
    assert.equal(corrected.body.data.replacementExpense.totalPaise, 12000);

    const replay = await correctionRequest();
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(replay.body.data.replacementExpense._id, replacementId);

    const storedOriginal = await Expense.findById(originalId);
    const storedReplacement = await Expense.findById(replacementId);
    assert.equal(storedOriginal.status, "reversed");
    assert.equal(String(storedOriginal.reversedByExpense), replacementId);
    assert.equal(String(storedReplacement.correctsExpense), originalId);

    const reversal = await ExpenseReversal.findOne({ groupId, expenseId: originalId });
    assert.equal(String(reversal.replacementExpenseId), replacementId);

    const balances = await readBalances(groupId, owner.token);
    assertZeroSum(balances);
    const byId = new Map(balances.map((item) => [item.userId, item.balancePaise]));
    assert.equal(byId.get(String(owner.user._id)), 8000);
    assert.equal(byId.get(String(aarav.user._id)), -3000);
    assert.equal(byId.get(String(rahul.user._id)), -5000);
});

test("non-members cannot read another group's data", async () => {
    const { owner, groupId } = await createFixture();
    const outsider = await createUser("Outsider", "outsider.integration@example.com");

    const groupRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", outsider.authorization);
    assert.equal(groupRead.status, 403);

    const balancesRead = await request(app)
        .get(`/api/v1/groups/${groupId}/balances`)
        .set("Authorization", outsider.authorization);
    assert.equal(balancesRead.status, 403);

    const expensesRead = await request(app)
        .get(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", outsider.authorization);
    assert.equal(expensesRead.status, 403);

    assert.ok(owner.token);
});

test("active members can rename their group, and non-members cannot", async () => {
    const { aarav, groupId } = await createFixture();
    const outsider = await createUser("Rename Outsider", "rename.outsider@example.com");

    const renamed = await request(app)
        .patch(`/api/v1/groups/${groupId}`)
        .set("Authorization", aarav.authorization)
        .send({ name: "  Weekend Away  " });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.data.group.name, "Weekend Away");
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "group.renamed",
        actorId: aarav.user._id,
        "details.previousName": "Integration Trip",
        "details.newName": "Weekend Away"
    }));

    const forbidden = await request(app)
        .patch(`/api/v1/groups/${groupId}`)
        .set("Authorization", outsider.authorization)
        .send({ name: "Outsider Rename" });
    assert.equal(forbidden.status, 403);
});

test("failed expense ledger write rolls back the expense and group version", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const groupBefore = await Group.findById(groupId).lean();
    const activityCountBefore = await GroupActivity.countDocuments({ groupId });
    const originalInsertMany = LedgerEntry.insertMany;
    const originalConsoleError = console.error;

    LedgerEntry.insertMany = async function injectedFailure() {
        throw new Error("Injected ledger insert failure for rollback test.");
    };
    console.error = () => {};

    let response;
    try {
        response = await createExpense({
            groupId,
            token: owner.token,
            payload: expensePayload({
                paidBy: owner.user,
                members: [owner.user, aarav.user, rahul.user]
            }),
            key: "rollback-expense-key"
        });
    } finally {
        LedgerEntry.insertMany = originalInsertMany;
        console.error = originalConsoleError;
    }

    assert.equal(response.status, 500);
    assert.equal(await Expense.countDocuments({ groupId }), 0);
    assert.equal(await LedgerEntry.countDocuments({ groupId }), 0);
    assert.equal(await GroupActivity.countDocuments({ groupId }), activityCountBefore);

    const groupAfter = await Group.findById(groupId).lean();
    assert.equal(groupAfter.ledgerVersion, groupBefore.ledgerVersion);
});

test("failed correction ledger write rolls back replacement, reversal and source status", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const originalResponse = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({
            paidBy: owner.user,
            members: [owner.user, aarav.user, rahul.user]
        }),
        key: "rollback-correction-source"
    });
    const originalId = originalResponse.body.data.expense._id;
    const groupBefore = await Group.findById(groupId).lean();
    const ledgerCountBefore = await LedgerEntry.countDocuments({ groupId });
    const activityCountBefore = await GroupActivity.countDocuments({ groupId });
    const originalInsertMany = LedgerEntry.insertMany;
    const originalConsoleError = console.error;

    LedgerEntry.insertMany = async function injectedFailure() {
        throw new Error("Injected correction ledger insert failure.");
    };
    console.error = () => {};

    let response;
    try {
        response = await request(app)
            .post(`/api/v1/groups/${groupId}/expenses/${originalId}/correct`)
            .set("Authorization", `Bearer ${owner.token}`)
            .set("Idempotency-Key", "rollback-correction-key")
            .send({
                reason: "Rollback integration test",
                replacement: {
                    description: "Replacement should roll back",
                    totalPaise: 12000,
                    paidBy: String(owner.user._id),
                    splitType: "custom",
                    participants: [
                        { memberId: String(owner.user._id), amountPaise: 4000 },
                        { memberId: String(aarav.user._id), amountPaise: 3000 },
                        { memberId: String(rahul.user._id), amountPaise: 5000 }
                    ]
                }
            });
    } finally {
        LedgerEntry.insertMany = originalInsertMany;
        console.error = originalConsoleError;
    }

    assert.equal(response.status, 500);
    assert.equal(await Expense.countDocuments({ groupId }), 1);
    assert.equal(await ExpenseReversal.countDocuments({ groupId }), 0);
    assert.equal(await LedgerEntry.countDocuments({ groupId }), ledgerCountBefore);
    assert.equal(await GroupActivity.countDocuments({ groupId }), activityCountBefore);

    const originalAfter = await Expense.findById(originalId);
    assert.equal(originalAfter.status, "active");
    assert.equal(originalAfter.reversedByExpense, null);

    const groupAfter = await Group.findById(groupId).lean();
    assert.equal(groupAfter.ledgerVersion, groupBefore.ledgerVersion);

    const balances = await readBalances(groupId, owner.token);
    assertZeroSum(balances);
});


test("group invitations are token-hashed, email-bound and accepted transactionally", async () => {
    const { owner, aarav, groupId } = await createFixture();
    const invitee = await createUser("Xavier", "xavier.invited@example.com");
    const outsider = await createUser("Wrong Account", "wrong.invitee@example.com");

    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", aarav.authorization)
        .send({ email: invitee.user.email });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.data.delivery, { inApp: true, email: "sent" });
    const inviteUrl = created.body.data.inviteUrl;
    const token = inviteUrl.split("/invite/").at(-1);
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "member.invited",
        entityId: created.body.data.invitation._id
    }));
    assert.ok(token);
    assert.equal(created.body.data.invitation.email, invitee.user.email);
    assert.equal("tokenHash" in created.body.data.invitation, false);

    const stored = await GroupInvitation.findById(created.body.data.invitation._id).select("+tokenHash");
    assert.ok(stored.tokenHash);
    assert.notEqual(stored.tokenHash, token);

    const preview = await request(app).get(`/api/v1/invitations/${token}`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.invitation.status, "pending");
    assert.equal(preview.body.data.invitation.group.name, "Integration Trip");
    assert.notEqual(preview.body.data.invitation.email, invitee.user.email);

    const wrongAccount = await request(app)
        .post(`/api/v1/invitations/${token}/accept`)
        .set("Authorization", outsider.authorization);
    assert.equal(wrongAccount.status, 403);

    const accepted = await request(app)
        .post(`/api/v1/invitations/${token}/accept`)
        .set("Authorization", invitee.authorization);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.invitation.status, "accepted");
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "member.joined",
        entityId: invitee.user._id,
        "details.joinedVia": "email_invitation"
    }));
    assert.ok(accepted.body.data.group.members.some((member) =>
        String(member.userId._id || member.userId) === String(invitee.user._id) && member.membershipStatus === "active"
    ));

    const duplicateAccept = await request(app)
        .post(`/api/v1/invitations/${token}/accept`)
        .set("Authorization", invitee.authorization);
    assert.equal(duplicateAccept.status, 409);

    const groupRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", invitee.authorization);
    assert.equal(groupRead.status, 200);
    assert.ok(owner.token);
});

test("invitations can be listed, resent with token rotation, and revoked", async () => {
    const { owner, aarav, groupId } = await createFixture();
    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", owner.authorization)
        .send({ email: "new.person@example.com" });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const invitationId = created.body.data.invitation._id;
    const oldToken = created.body.data.inviteUrl.split("/invite/").at(-1);

    const listed = await request(app)
        .get(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", aarav.authorization);
    assert.equal(listed.status, 200);
    assert.ok(listed.body.data.invitations.some((item) => item._id === invitationId));
    assert.ok(listed.body.data.invitations.every((item) => !("tokenHash" in item)));

    const resent = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/resend`)
        .set("Authorization", owner.authorization);
    assert.equal(resent.status, 200, JSON.stringify(resent.body));
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "member.invitation_resent",
        entityId: invitationId
    }));
    const newToken = resent.body.data.inviteUrl.split("/invite/").at(-1);
    assert.notEqual(newToken, oldToken);

    const oldPreview = await request(app).get(`/api/v1/invitations/${oldToken}`);
    assert.equal(oldPreview.status, 404);
    const newPreview = await request(app).get(`/api/v1/invitations/${newToken}`);
    assert.equal(newPreview.status, 200);

    const revoked = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/revoke`)
        .set("Authorization", owner.authorization);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.invitation.status, "revoked");
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "member.invitation_revoked",
        entityId: invitationId
    }));

    const revokedPreview = await request(app).get(`/api/v1/invitations/${newToken}`);
    assert.equal(revokedPreview.status, 200);
    assert.equal(revokedPreview.body.data.invitation.status, "revoked");
    const accepted = await request(app)
        .post(`/api/v1/invitations/${newToken}/accept`)
        .set("Authorization", (await createUser("Invitee", "new.person@example.com")).authorization);
    assert.equal(accepted.status, 409);
});

test("expired invitations are rejected and may be resent with a fresh link", async () => {
    const { owner, groupId } = await createFixture();
    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", owner.authorization)
        .send({ email: "expired.person@example.com" });
    assert.equal(created.status, 201);

    const invitationId = created.body.data.invitation._id;
    const oldToken = created.body.data.inviteUrl.split("/invite/").at(-1);
    await GroupInvitation.updateOne({ _id: invitationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const expiredPreview = await request(app).get(`/api/v1/invitations/${oldToken}`);
    assert.equal(expiredPreview.status, 200);
    assert.equal(expiredPreview.body.data.invitation.status, "expired");

    const resent = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/resend`)
        .set("Authorization", owner.authorization);
    assert.equal(resent.status, 200, JSON.stringify(resent.body));
    assert.notEqual(resent.body.data.inviteUrl.split("/invite/").at(-1), oldToken);
    assert.equal(resent.body.data.invitation.status, "pending");
});

test("members cannot be removed with an outstanding balance; settled members are deactivated without deleting history", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const created = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({ paidBy: owner.user, members: [owner.user, aarav.user, rahul.user] }),
        key: "remove-member-expense"
    });
    assert.equal(created.status, 201);

    const removeBeforeSettlement = await request(app)
        .post(`/api/v1/groups/${groupId}/members/${aarav.user._id}/remove`)
        .set("Authorization", owner.authorization);
    assert.equal(removeBeforeSettlement.status, 409);

    const payment = await request(app)
        .post(`/api/v1/groups/${groupId}/settlements`)
        .set("Authorization", aarav.authorization)
        .set("Idempotency-Key", "remove-member-settlement")
        .send({ toMemberId: String(owner.user._id), amountPaise: 30000 });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));

    const removeAfterSettlement = await request(app)
        .post(`/api/v1/groups/${groupId}/members/${aarav.user._id}/remove`)
        .set("Authorization", owner.authorization);
    assert.equal(removeAfterSettlement.status, 200, JSON.stringify(removeAfterSettlement.body));

    const historicalMember = removeAfterSettlement.body.data.group.members.find((member) =>
        String(member.userId._id || member.userId) === String(aarav.user._id)
    );
    assert.equal(historicalMember.membershipStatus, "inactive");
    assert.ok(historicalMember.removedAt);

    const memberGroupRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", aarav.authorization);
    assert.equal(memberGroupRead.status, 403);

    const balances = await readBalances(groupId, owner.token);
    assertZeroSum(balances);
    assert.equal(balances.find((item) => item.userId === String(aarav.user._id)).balancePaise, 0);

    const oldExpenseStillExists = await Expense.findById(created.body.data.expense._id);
    assert.ok(oldExpenseStillExists);

    const inactiveMemberExpense = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({ paidBy: owner.user, members: [owner.user, aarav.user] }),
        key: "inactive-member-expense"
    });
    assert.equal(inactiveMemberExpense.status, 400);
});

test("only the group owner can remove members, and active invitees cannot be invited again", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();

    const duplicateInvite = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", owner.authorization)
        .send({ email: aarav.user.email });
    assert.equal(duplicateInvite.status, 409);

    const nonOwnerRemoval = await request(app)
        .post(`/api/v1/groups/${groupId}/members/${rahul.user._id}/remove`)
        .set("Authorization", aarav.authorization);
    assert.equal(nonOwnerRemoval.status, 403);
});


test("invitees can decline invitations, and declined links cannot be accepted", async () => {
    const { owner, groupId } = await createFixture();
    const invitee = await createUser("Declining User", "decline.invitee@example.com");

    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", owner.authorization)
        .send({ email: invitee.user.email });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const token = created.body.data.inviteUrl.split("/invite/").at(-1);

    const declined = await request(app)
        .post(`/api/v1/invitations/${token}/decline`)
        .set("Authorization", invitee.authorization);
    assert.equal(declined.status, 200, JSON.stringify(declined.body));
    assert.equal(declined.body.data.invitation.status, "declined");
    assert.ok(await GroupActivity.findOne({
        groupId,
        type: "member.invitation_declined",
        entityId: created.body.data.invitation._id
    }));

    const retryAccept = await request(app)
        .post(`/api/v1/invitations/${token}/accept`)
        .set("Authorization", invitee.authorization);
    assert.equal(retryAccept.status, 409);

    const groupRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", invitee.authorization);
    assert.equal(groupRead.status, 403);
});

test("only the inviter or group owner can resend or revoke a pending invitation", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", aarav.authorization)
        .send({ email: "management.invitee@example.com" });
    assert.equal(created.status, 201);
    const invitationId = created.body.data.invitation._id;

    const otherMemberResend = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/resend`)
        .set("Authorization", rahul.authorization);
    assert.equal(otherMemberResend.status, 403);

    const otherMemberRevoke = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/revoke`)
        .set("Authorization", rahul.authorization);
    assert.equal(otherMemberRevoke.status, 403);

    const ownerRevoke = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations/${invitationId}/revoke`)
        .set("Authorization", owner.authorization);
    assert.equal(ownerRevoke.status, 200);
});


test("a group member can invite another account and the invitation appears in the recipient inbox", async () => {
    const { aarav, groupId } = await createFixture();
    const invitee = await createUser("Xavier", "xavier.inbox@example.com");
    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", aarav.authorization)
        .send({ email: invitee.user.email });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.recipientHasAccount, true);
    assert.equal(String(created.body.data.invitation.inviteeUserId), String(invitee.user._id));

    const inbox = await request(app)
        .get("/api/v1/invitations/mine")
        .set("Authorization", invitee.authorization);
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    assert.equal(inbox.body.data.invitations.length, 1);
    assert.equal(inbox.body.data.invitations[0].groupId.name, "Integration Trip");
    assert.equal(inbox.body.data.invitations[0].invitedBy.name, "Aarav");
    assert.equal("tokenHash" in inbox.body.data.invitations[0], false);

    const outsider = await createUser("Outsider", "inbox.outsider@example.com");
    const outsiderInbox = await request(app)
        .get("/api/v1/invitations/mine")
        .set("Authorization", outsider.authorization);
    assert.equal(outsiderInbox.status, 200);
    assert.equal(outsiderInbox.body.data.invitations.length, 0);

    const accepted = await request(app)
        .post(`/api/v1/invitations/mine/${created.body.data.invitation._id}/accept`)
        .set("Authorization", invitee.authorization);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.invitation.status, "accepted");
    assert.ok(accepted.body.data.group.members.some((member) =>
        String(member.userId._id || member.userId) === String(invitee.user._id)
            && member.membershipStatus === "active"
    ));
});

test("email invitations created before registration appear after signup", async () => {
    const { owner, groupId } = await createFixture();
    const email = "new.after.invite@example.com";
    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/invitations`)
        .set("Authorization", owner.authorization)
        .send({ email });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.recipientHasAccount, false);

    const registration = await request(app)
        .post("/api/v1/auth/register")
        .send({ name: "New Invitee", email, password: "Password123!" });
    assert.equal(registration.status, 201, JSON.stringify(registration.body));
    const verified = await verifyEmailAddress(email);
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const verifiedToken = verified.body.data.token;
    const verifiedUserId = verified.body.data.user._id;

    const inbox = await request(app)
        .get("/api/v1/invitations/mine")
        .set("Authorization", `Bearer ${verifiedToken}`);
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.data.invitations.length, 1);

    const accepted = await request(app)
        .post(`/api/v1/invitations/mine/${created.body.data.invitation._id}/accept`)
        .set("Authorization", `Bearer ${verifiedToken}`);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.ok(accepted.body.data.group.members.some((member) =>
        String(member.userId._id || member.userId) === verifiedUserId
    ));
});

test("any active group member can create reusable join links for existing and new accounts", async () => {
    const { aarav, rahul, groupId } = await createFixture();
    const outsider = await createUser("Outsider", "join.link.outsider@example.com");

    const outsiderAttempt = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links`)
        .set("Authorization", outsider.authorization);
    assert.equal(outsiderAttempt.status, 403);

    await Group.updateOne(
        { _id: groupId },
        { $set: { "members.$[member].membershipStatus": "inactive" } },
        { arrayFilters: [{ "member.userId": rahul.user._id }] }
    );
    const inactiveMemberAttempt = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links`)
        .set("Authorization", rahul.authorization);
    assert.equal(inactiveMemberAttempt.status, 403);

    const created = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links`)
        .set("Authorization", aarav.authorization);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(String(created.body.data.joinLink.createdBy), String(aarav.user._id));
    assert.equal("tokenHash" in created.body.data.joinLink, false);
    const token = created.body.data.joinUrl.split("/join/").at(-1);
    const stored = await GroupJoinLink.findById(created.body.data.joinLink._id).select("+tokenHash");
    assert.equal(stored.tokenHash, require("node:crypto").createHash("sha256").update(token).digest("hex"));

    const preview = await request(app).get(`/api/v1/invitations/join-links/${token}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.data.joinLink.status, "active");
    assert.equal(preview.body.data.joinLink.group.name, "Integration Trip");

    // Existing active accounts join after authenticating and confirming the link.
    const existingUser = await createUser("Existing Joiner", "existing.joiner@example.com");
    const existingAccept = await request(app)
        .post(`/api/v1/invitations/join-links/${token}/accept`)
        .set("Authorization", existingUser.authorization);
    assert.equal(existingAccept.status, 200, JSON.stringify(existingAccept.body));
    assert.equal(existingAccept.body.data.alreadyMember, false);

    // A new account created from the same public link can accept immediately after signup.
    const newJoinerEmail = "new.joiner@example.com";
    const newRegistration = await request(app)
        .post("/api/v1/auth/register")
        .send({
            name: "New Joiner",
            email: newJoinerEmail,
            password: "Password123!",
            returnToPath: `/join/${token}`
        });
    assert.equal(newRegistration.status, 201, JSON.stringify(newRegistration.body));
    const verifiedNewJoiner = await verifyEmailAddress(newJoinerEmail);
    assert.equal(verifiedNewJoiner.status, 200, JSON.stringify(verifiedNewJoiner.body));
    assert.equal(verifiedNewJoiner.body.data.returnToPath, `/join/${token}`);
    const newAccept = await request(app)
        .post(`/api/v1/invitations/join-links/${token}/accept`)
        .set("Authorization", `Bearer ${verifiedNewJoiner.body.data.token}`);
    assert.equal(newAccept.status, 200, JSON.stringify(newAccept.body));
    assert.ok(newAccept.body.data.group.members.some((member) =>
        String(member.userId._id || member.userId) === verifiedNewJoiner.body.data.user._id
    ));

    const updatedLink = await GroupJoinLink.findById(created.body.data.joinLink._id);
    assert.equal(updatedLink.usesCount, 2);
    assert.equal(updatedLink.acceptedUsers.length, 2);

    // The member who created the link can revoke it.
    const memberRevoked = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links/${created.body.data.joinLink._id}/revoke`)
        .set("Authorization", aarav.authorization);
    assert.equal(memberRevoked.status, 200, JSON.stringify(memberRevoked.body));
    assert.equal(memberRevoked.body.data.joinLink.status, "revoked");
});

test("creating a new group join link rotates the old link and owner can revoke a member-created link", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const first = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links`)
        .set("Authorization", owner.authorization);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const firstToken = first.body.data.joinUrl.split("/join/").at(-1);

    const second = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links`)
        .set("Authorization", aarav.authorization);
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const secondToken = second.body.data.joinUrl.split("/join/").at(-1);

    const oldPreview = await request(app).get(`/api/v1/invitations/join-links/${firstToken}`);
    assert.equal(oldPreview.status, 200);
    assert.equal(oldPreview.body.data.joinLink.status, "revoked");

    const unrelatedMemberRevoke = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links/${second.body.data.joinLink._id}/revoke`)
        .set("Authorization", rahul.authorization);
    assert.equal(unrelatedMemberRevoke.status, 403);

    const revoked = await request(app)
        .post(`/api/v1/groups/${groupId}/join-links/${second.body.data.joinLink._id}/revoke`)
        .set("Authorization", owner.authorization);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.joinLink.status, "revoked");

    const newPreview = await request(app).get(`/api/v1/invitations/join-links/${secondToken}`);
    assert.equal(newPreview.status, 200);
    assert.equal(newPreview.body.data.joinLink.status, "revoked");
});


test("group activity is paginated, group-scoped, and excludes non-group expenses", async () => {
    const { owner, aarav, rahul, groupId } = await createFixture();
    const initialCount = await GroupActivity.countDocuments({ groupId });

    const firstExpense = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({ paidBy: owner.user, members: [owner.user, aarav.user, rahul.user], totalPaise: 90000 }),
        key: "activity-expense-key-01"
    });
    assert.equal(firstExpense.status, 201, JSON.stringify(firstExpense.body));

    const secondExpense = await createExpense({
        groupId,
        token: owner.token,
        payload: { ...expensePayload({ paidBy: owner.user, members: [owner.user, rahul.user], totalPaise: 30000 }), description: "Activity taxi" },
        key: "activity-expense-key-02"
    });
    assert.equal(secondExpense.status, 201, JSON.stringify(secondExpense.body));

    const replay = await createExpense({
        groupId,
        token: owner.token,
        payload: { ...expensePayload({ paidBy: owner.user, members: [owner.user, rahul.user], totalPaise: 30000 }), description: "Activity taxi" },
        key: "activity-expense-key-02"
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(await GroupActivity.countDocuments({ groupId }), initialCount + 2);

    // Direct/non-group expenses must never create records in this group timeline.
    const beforeDirect = await GroupActivity.countDocuments({ groupId });
    const directExpense = await request(app)
        .post("/api/v1/direct/expenses")
        .set("Authorization", owner.authorization)
        .set("Idempotency-Key", "activity-direct-expense-01")
        .send({
            participantIds: [String(owner.user._id), String(rahul.user._id)],
            description: "Non-group lunch",
            totalPaise: 12000,
            paidBy: String(owner.user._id),
            splitType: "equal",
            participants: [
                { memberId: String(owner.user._id) },
                { memberId: String(rahul.user._id) }
            ]
        });
    assert.equal(directExpense.status, 201, JSON.stringify(directExpense.body));
    assert.equal(await GroupActivity.countDocuments({ groupId }), beforeDirect);

    const firstPage = await request(app)
        .get(`/api/v1/groups/${groupId}/activity?limit=2`)
        .set("Authorization", owner.authorization);
    assert.equal(firstPage.status, 200, JSON.stringify(firstPage.body));
    assert.equal(firstPage.body.data.activities.length, 2);
    assert.equal(firstPage.body.data.pagination.hasMore, true);
    assert.ok(firstPage.body.data.pagination.nextCursor);
    assert.ok(firstPage.body.data.activities.every((activity) => activity.type === "expense.created"));

    const secondPage = await request(app)
        .get(`/api/v1/groups/${groupId}/activity?limit=2&cursor=${encodeURIComponent(firstPage.body.data.pagination.nextCursor)}`)
        .set("Authorization", owner.authorization);
    assert.equal(secondPage.status, 200, JSON.stringify(secondPage.body));
    const allIds = [
        ...firstPage.body.data.activities.map((activity) => String(activity._id)),
        ...secondPage.body.data.activities.map((activity) => String(activity._id))
    ];
    assert.equal(new Set(allIds).size, allIds.length, "Cursor pages must not repeat activity rows.");
    assert.ok(secondPage.body.data.activities.every((activity) => activity.type === "group.created"));

    const outsider = await createUser("Activity Outsider", "activity.outsider@example.com");
    const forbidden = await request(app)
        .get(`/api/v1/groups/${groupId}/activity`)
        .set("Authorization", outsider.authorization);
    assert.equal(forbidden.status, 403);
});


test("admin overview and user directory require the admin role", async () => {
    const regular = await createUser("Regular User", "regular.admin-test@example.com");
    const admin = await createUser("Platform Admin", "admin.admin-test@example.com");
    admin.user.role = "admin";
    await admin.user.save();

    const group = await Group.create({
        name: "Admin Metrics Group",
        createdBy: regular.user._id,
        members: [{ userId: regular.user._id, role: "owner", membershipStatus: "active" }]
    });
    await Expense.create({
        groupId: group._id,
        description: "Metrics expense",
        totalPaise: 12345,
        paidBy: regular.user._id,
        splitType: "equal",
        splits: [{ memberId: regular.user._id, amountPaise: 12345 }],
        createdBy: regular.user._id,
        idempotencyKey: "admin-metrics-expense-1",
        requestHash: "admin-metrics-hash"
    });

    const forbidden = await request(app)
        .get("/api/v1/admin/overview")
        .set("Authorization", regular.authorization);
    assert.equal(forbidden.status, 403);

    const overview = await request(app)
        .get("/api/v1/admin/overview")
        .set("Authorization", admin.authorization);
    assert.equal(overview.status, 200, JSON.stringify(overview.body));
    assert.equal(overview.body.data.users.total, 2);
    assert.equal(overview.body.data.groups.total, 1);
    assert.equal(overview.body.data.groupExpenses.total, 1);
    assert.equal(overview.body.data.groupExpenses.activeTotalPaise, 12345);
    assert.ok(Array.isArray(overview.body.data.signupTrend));
    assert.ok(overview.body.data.recentUsers.every((user) => !("passwordHash" in user)));

    const users = await request(app)
        .get("/api/v1/admin/users?q=regular")
        .set("Authorization", admin.authorization);
    assert.equal(users.status, 200, JSON.stringify(users.body));
    assert.equal(users.body.data.pagination.total, 1);
    assert.equal(users.body.data.users[0].email, "regular.admin-test@example.com");
    assert.equal("passwordHash" in users.body.data.users[0], false);

    const unauthenticated = await request(app).get("/api/v1/admin/users");
    assert.equal(unauthenticated.status, 401);
});
