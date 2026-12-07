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
const ExpenseDeletion = require("../src/models/ExpenseDeletion");
const LedgerEntry = require("../src/models/LedgerEntry");
const Settlement = require("../src/models/Settlement");
const GroupInvitation = require("../src/models/GroupInvitation");
const GroupJoinLink = require("../src/models/GroupJoinLink");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_leave_group_integration",
        serverSelectionTimeoutMS: 15000
    });

    await Promise.all([
        User, Group, Expense, ExpenseReversal, ExpenseDeletion,
        LedgerEntry, Settlement, GroupInvitation, GroupJoinLink
    ].map((model) => model.syncIndexes()));
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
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
    const owner = await createUser("Bhanu", "bhanu.leave@example.com");
    const member = await createUser("Aarav", "aarav.leave@example.com");
    const other = await createUser("Rahul", "rahul.leave@example.com");

    const response = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", owner.authorization)
        .send({ name: "Leave Test Group" });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const groupId = response.body.data.group._id;

    await Group.updateOne(
        { _id: groupId },
        { $push: { members: { $each: [
            { userId: member.user._id, role: "member", membershipStatus: "active" },
            { userId: other.user._id, role: "member", membershipStatus: "active" }
        ] } } }
    );

    return { owner, member, other, groupId };
}

function expensePayload({ paidBy, participants, totalPaise = 90000 }) {
    return {
        description: "Leave group test expense",
        totalPaise,
        paidBy: String(paidBy._id),
        splitType: "equal",
        participants: participants.map((user) => ({ memberId: String(user._id) }))
    };
}

async function createExpense({ groupId, token, payload, key = "leave-expense-key-01" }) {
    return request(app)
        .post(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", `Bearer ${token}`)
        .set("Idempotency-Key", key)
        .send(payload);
}

test("member cannot leave while owing money; can leave after settlement and history is retained", async () => {
    const { owner, member, other, groupId } = await createFixture();
    const expense = await createExpense({
        groupId,
        token: owner.token,
        payload: expensePayload({ paidBy: owner.user, participants: [owner.user, member.user, other.user] })
    });
    assert.equal(expense.status, 201, JSON.stringify(expense.body));

    const blocked = await request(app)
        .post(`/api/v1/groups/${groupId}/leave`)
        .set("Authorization", member.authorization)
        .send({});
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /owe|outstanding|settle/i);

    const settlement = await request(app)
        .post(`/api/v1/groups/${groupId}/settlements`)
        .set("Authorization", member.authorization)
        .set("Idempotency-Key", "leave-member-settlement-01")
        .send({ toMemberId: String(owner.user._id), amountPaise: 30000 });
    assert.equal(settlement.status, 201, JSON.stringify(settlement.body));

    const left = await request(app)
        .post(`/api/v1/groups/${groupId}/leave`)
        .set("Authorization", member.authorization)
        .send({});
    assert.equal(left.status, 200, JSON.stringify(left.body));

    const historical = left.body.data.group.members.find((row) => String(row.userId._id || row.userId) === String(member.user._id));
    assert.equal(historical.membershipStatus, "inactive");
    assert.ok(historical.removedAt);
    assert.ok(await Expense.findById(expense.body.data.expense._id));

    const inaccessibleGroup = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", member.authorization);
    assert.equal(inaccessibleGroup.status, 403);

    const memberGroups = await request(app)
        .get("/api/v1/groups")
        .set("Authorization", member.authorization);
    assert.equal(memberGroups.status, 200);
    assert.equal(memberGroups.body.data.groups.length, 0);
});

test("member cannot leave while the group owes them money", async () => {
    const { owner, member, other, groupId } = await createFixture();
    const expense = await createExpense({
        groupId,
        token: member.token,
        key: "leave-creditor-expense-01",
        payload: expensePayload({ paidBy: member.user, participants: [member.user, owner.user], totalPaise: 60000 })
    });
    assert.equal(expense.status, 201, JSON.stringify(expense.body));

    const blocked = await request(app)
        .post(`/api/v1/groups/${groupId}/leave`)
        .set("Authorization", member.authorization)
        .send({});
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /owes you|outstanding|settle/i);
});

test("owner must transfer ownership to an active member before leaving", async () => {
    const { owner, member, other, groupId } = await createFixture();

    const missingSuccessor = await request(app)
        .post(`/api/v1/groups/${groupId}/leave`)
        .set("Authorization", owner.authorization)
        .send({});
    assert.equal(missingSuccessor.status, 400);

    const left = await request(app)
        .post(`/api/v1/groups/${groupId}/leave`)
        .set("Authorization", owner.authorization)
        .send({ transferOwnershipTo: String(member.user._id) });
    assert.equal(left.status, 200, JSON.stringify(left.body));
    assert.equal(String(left.body.data.group.createdBy._id || left.body.data.group.createdBy), String(member.user._id));

    const formerOwner = left.body.data.group.members.find((row) => String(row.userId._id || row.userId) === String(owner.user._id));
    const newOwner = left.body.data.group.members.find((row) => String(row.userId._id || row.userId) === String(member.user._id));
    assert.equal(formerOwner.membershipStatus, "inactive");
    assert.equal(newOwner.membershipStatus, "active");
    assert.equal(newOwner.role, "owner");

    const newOwnerCanRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", member.authorization);
    assert.equal(newOwnerCanRead.status, 200);

    const oldOwnerCannotRead = await request(app)
        .get(`/api/v1/groups/${groupId}`)
        .set("Authorization", owner.authorization);
    assert.equal(oldOwnerCannotRead.status, 403);
});

test("owner cannot leave a group with no other active member", async () => {
    const owner = await createUser("Solo Owner", "solo.owner.leave@example.com");
    const created = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", owner.authorization)
        .send({ name: "Solo Group" });
    assert.equal(created.status, 201);

    const response = await request(app)
        .post(`/api/v1/groups/${created.body.data.group._id}/leave`)
        .set("Authorization", owner.authorization)
        .send({});
    assert.equal(response.status, 409);
    assert.match(response.body.message, /only active member|add another member/i);
});
