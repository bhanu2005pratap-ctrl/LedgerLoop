// Focused integration tests for soft deletion of active expenses.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-expense-deletion-test-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const Expense = require("../src/models/Expense");
const ExpenseReversal = require("../src/models/ExpenseReversal");
const ExpenseDeletion = require("../src/models/ExpenseDeletion");
const LedgerEntry = require("../src/models/LedgerEntry");
const Settlement = require("../src/models/Settlement");
const GroupInvitation = require("../src/models/GroupInvitation");
const GroupJoinLink = require("../src/models/GroupJoinLink");
const EmailVerificationToken = require("../src/models/EmailVerificationToken");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_expense_deletion_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([
        User, Group, Expense, ExpenseReversal, ExpenseDeletion, LedgerEntry,
        Settlement, GroupInvitation, GroupJoinLink, EmailVerificationToken
    ].map((model) => model.syncIndexes()));
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(
        Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({}))
    );
});

async function createUser(name, email) {
    const passwordHash = await bcrypt.hash("Password123!", 4);
    const user = await User.create({
        name,
        email,
        passwordHash,
        emailVerified: true,
        emailVerifiedAt: new Date()
    });
    const token = jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return { user, token, authorization: `Bearer ${token}` };
}

async function createFixture() {
    const owner = await createUser("Group Owner", "delete.owner@example.com");
    const payer = await createUser("Payer", "delete.payer@example.com");
    const creator = await createUser("Expense Creator", "delete.creator@example.com");
    const other = await createUser("Other Member", "delete.other@example.com");

    const groupResponse = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", owner.authorization)
        .send({ name: "Deletion Test Group" });
    assert.equal(groupResponse.status, 201, JSON.stringify(groupResponse.body));
    const groupId = groupResponse.body.data.group._id;

    await Group.updateOne(
        { _id: groupId },
        { $push: { members: { $each: [
            { userId: payer.user._id, role: "member", membershipStatus: "active" },
            { userId: creator.user._id, role: "member", membershipStatus: "active" },
            { userId: other.user._id, role: "member", membershipStatus: "active" }
        ] } } }
    );

    return { owner, payer, creator, other, groupId };
}

async function createTestExpense({ groupId, creator, payer, owner, other }) {
    const response = await request(app)
        .post(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", creator.authorization)
        .set("Idempotency-Key", `delete-test-expense-${new mongoose.Types.ObjectId()}`)
        .send({
            description: "Dinner to delete",
            totalPaise: 90000,
            paidBy: String(payer.user._id),
            splitType: "equal",
            participants: [
                { memberId: String(owner.user._id) },
                { memberId: String(other.user._id) }
            ]
        });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.data.expense;
}

async function readBalances(groupId, authorization) {
    const response = await request(app)
        .get(`/api/v1/groups/${groupId}/balances`)
        .set("Authorization", authorization);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data.balances;
}

function assertZeroSum(balances) {
    const total = balances.reduce((sum, item) => sum + BigInt(item.balancePaise), 0n);
    assert.equal(total, 0n);
}

test("only payer or group owner can delete; creator-only and other members are forbidden", async () => {
    const fixture = await createFixture();
    const expense = await createTestExpense(fixture);
    const url = `/api/v1/groups/${fixture.groupId}/expenses/${expense._id}/delete`;

    const creatorAttempt = await request(app)
        .post(url)
        .set("Authorization", fixture.creator.authorization)
        .set("Idempotency-Key", "creator-delete-attempt-001")
        .send({});
    assert.equal(creatorAttempt.status, 403);

    const otherAttempt = await request(app)
        .post(url)
        .set("Authorization", fixture.other.authorization)
        .set("Idempotency-Key", "other-delete-attempt-001")
        .send({});
    assert.equal(otherAttempt.status, 403);

    const payerDelete = await request(app)
        .post(url)
        .set("Authorization", fixture.payer.authorization)
        .set("Idempotency-Key", "payer-delete-expense-001")
        .send({});
    assert.equal(payerDelete.status, 201, JSON.stringify(payerDelete.body));

    const deleted = await Expense.findById(expense._id);
    assert.equal(deleted.status, "deleted");
    assert.equal(String(deleted.deletedBy), String(fixture.payer.user._id));
    assert.ok(deleted.deletedAt);

    const deletionRecord = await ExpenseDeletion.findOne({ expenseId: expense._id });
    assert.ok(deletionRecord);
    assert.equal(String(deletionRecord.deletedBy), String(fixture.payer.user._id));

    const deletionEntries = await LedgerEntry.find({
        referenceType: "expense_deletion",
        referenceId: expense._id
    });
    assert.equal(deletionEntries.length, 3);
    assertZeroSum(deletionEntries.map((entry) => ({ balancePaise: entry.deltaPaise })));
    assertZeroSum(await readBalances(fixture.groupId, fixture.owner.authorization));
});

test("group owner can delete an expense they neither created nor paid for", async () => {
    const fixture = await createFixture();
    const expense = await createTestExpense(fixture);
    const response = await request(app)
        .post(`/api/v1/groups/${fixture.groupId}/expenses/${expense._id}/delete`)
        .set("Authorization", fixture.owner.authorization)
        .set("Idempotency-Key", "owner-delete-expense-001")
        .send({ reason: "Duplicate entry" });

    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.data.deletion.reason, "Duplicate entry");
    const stored = await Expense.findById(expense._id);
    assert.equal(stored.status, "deleted");
    assert.equal(stored.deletionReason, "Duplicate entry");
});

test("expense deletion is idempotent and a second deletion with another key is rejected", async () => {
    const fixture = await createFixture();
    const expense = await createTestExpense(fixture);
    const url = `/api/v1/groups/${fixture.groupId}/expenses/${expense._id}/delete`;
    const headers = {
        Authorization: fixture.payer.authorization,
        "Idempotency-Key": "same-delete-request-001"
    };

    const first = await request(app).post(url).set(headers).send({});
    assert.equal(first.status, 201, JSON.stringify(first.body));

    const replay = await request(app).post(url).set(headers).send({});
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(String(replay.body.data.deletion._id), String(first.body.data.deletion._id));

    const changedPayload = await request(app).post(url).set(headers).send({ reason: "Different reason" });
    assert.equal(changedPayload.status, 409);

    const secondKey = await request(app)
        .post(url)
        .set("Authorization", fixture.payer.authorization)
        .set("Idempotency-Key", "second-delete-request-001")
        .send({});
    assert.equal(secondKey.status, 409);

    assert.equal(await ExpenseDeletion.countDocuments({ expenseId: expense._id }), 1);
});

test("reversed or corrected expenses cannot be deleted", async () => {
    const fixture = await createFixture();
    const expense = await createTestExpense(fixture);

    const reversal = await request(app)
        .post(`/api/v1/groups/${fixture.groupId}/expenses/${expense._id}/reverse`)
        .set("Authorization", fixture.creator.authorization)
        .set("Idempotency-Key", "reverse-before-delete-001")
        .send({ reason: "The entry was incorrect" });
    assert.equal(reversal.status, 201, JSON.stringify(reversal.body));

    const deletion = await request(app)
        .post(`/api/v1/groups/${fixture.groupId}/expenses/${expense._id}/delete`)
        .set("Authorization", fixture.payer.authorization)
        .set("Idempotency-Key", "delete-reversed-expense-001")
        .send({});
    assert.equal(deletion.status, 409);
    assert.equal(await ExpenseDeletion.countDocuments({ expenseId: expense._id }), 0);
});
