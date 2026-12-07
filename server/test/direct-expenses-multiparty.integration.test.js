const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-multi-party-tests-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const Budget = require("../src/models/Budget");
const DirectPair = require("../src/models/DirectPair");
const DirectExpense = require("../src/models/DirectExpense");
const DirectLedgerEntry = require("../src/models/DirectLedgerEntry");
const DirectSettlement = require("../src/models/DirectSettlement");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_non_group_multiparty_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([User, Group, Budget, DirectPair, DirectExpense, DirectLedgerEntry, DirectSettlement].map((model) => model.syncIndexes()));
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
    const user = await User.create({ name, email, passwordHash, emailVerified: true, emailVerifiedAt: new Date() });
    const token = jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return { user, authorization: `Bearer ${token}` };
}

function multiParticipantPayload({ users, totalPaise = 90000, paidBy = users[0], allocations, description = "Shared non-group dinner" }) {
    return {
        participantIds: users.map((item) => String(item.user._id)).sort(),
        description,
        totalPaise,
        paidBy: String(paidBy.user._id),
        splitType: "custom",
        category: "food",
        participants: users.map((user, index) => ({ memberId: String(user.user._id), amountPaise: allocations[index] }))
    };
}

async function createExpense({ currentUser, payload, key }) {
    return request(app).post("/api/v1/direct/expenses")
        .set("Authorization", currentUser.authorization)
        .set("Idempotency-Key", key)
        .send(payload);
}

async function fetchLedger(currentUser, users) {
    const slug = users.map((item) => String(item.user._id)).sort().join(".");
    const response = await request(app).get(`/api/v1/direct/ledger/${slug}`).set("Authorization", currentUser.authorization);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
}

function ledgerSlug(users) {
    return users.map((item) => String(item.user._id)).sort().join(".");
}

test("non-group expenses support three or more people with exact splits and no group creation", async () => {
    const alex = await createUser("Alex Three", "alex.three@example.com");
    const bhanu = await createUser("Bhanu Three", "bhanu.three@example.com");
    const tester = await createUser("Tester Three", "tester.three@example.com");
    const beforeGroups = await Group.countDocuments({});
    const payload = multiParticipantPayload({ users: [alex, bhanu, tester], allocations: [50000, 25000, 15000] });

    const created = await createExpense({ currentUser: alex, payload, key: "non-group-3p-create-1" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.expense.participants.length, 3);
    assert.equal(created.body.data.expense.splits.length, 3);
    assert.equal(await Group.countDocuments({}), beforeGroups);
    assert.equal(await DirectPair.countDocuments({}), 1);
    assert.equal(await DirectLedgerEntry.countDocuments({ pairKey: created.body.data.expense.pairKey }), 3);

    const ledger = await fetchLedger(alex, [alex, bhanu, tester]);
    assert.equal(ledger.participants.length, 3);
    assert.equal(ledger.currentBalancePaise, 40000);
    assert.deepEqual(ledger.balances.map((item) => item.balancePaise).sort((a, b) => a - b), [-25000, -15000, 40000]);

    const analytics = await request(app).get("/api/v1/analytics?range=1m").set("Authorization", bhanu.authorization);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    assert.equal(analytics.body.data.summary.mySharePaise, 25000);
    assert.equal(analytics.body.data.summary.paidByMePaise, 0);
    assert.equal(analytics.body.data.summary.groupSpendPaise, 0);
    assert.equal(analytics.body.data.summary.directExpenseCount, 1);
});

test("overlapping participant sets keep independent ledgers and balances", async () => {
    const alex = await createUser("Alex Sets", "alex.sets@example.com");
    const bhanu = await createUser("Bhanu Sets", "bhanu.sets@example.com");
    const tester = await createUser("Tester Sets", "tester.sets@example.com");
    const first = await createExpense({ currentUser: alex, payload: multiParticipantPayload({ users: [alex, bhanu, tester], allocations: [30000, 30000, 30000] }), key: "non-group-set-abc-1" });
    const second = await createExpense({ currentUser: alex, payload: multiParticipantPayload({ users: [alex, bhanu], totalPaise: 10000, allocations: [5000, 5000] }), key: "non-group-set-ab-1" });

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.notEqual(first.body.data.expense.pairKey, second.body.data.expense.pairKey);
    assert.equal(await DirectPair.countDocuments({}), 2);
    const abcLedger = await fetchLedger(alex, [alex, bhanu, tester]);
    const abLedger = await fetchLedger(alex, [alex, bhanu]);
    assert.equal(abcLedger.currentBalancePaise, 60000);
    assert.equal(abLedger.currentBalancePaise, 5000);
    assert.equal(abcLedger.expenses.length, 1);
    assert.equal(abLedger.expenses.length, 1);

    const listed = await request(app).get("/api/v1/direct/people").set("Authorization", alex.authorization);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.equal(listed.body.data.ledgers.length, 2);

    const stranger = await createUser("Stranger Sets", "stranger.sets@example.com");
    const forbidden = await request(app).get(`/api/v1/direct/ledger/${ledgerSlug([alex, bhanu, tester])}`)
        .set("Authorization", stranger.authorization);
    assert.equal(forbidden.status, 403);
});

test("multi-person settlement suggestions and payments target creditors within their participant ledger", async () => {
    const alex = await createUser("Alex Settle", "alex.settle@example.com");
    const bhanu = await createUser("Bhanu Settle", "bhanu.settle@example.com");
    const tester = await createUser("Tester Settle", "tester.settle@example.com");
    const users = [alex, bhanu, tester];
    const created = await createExpense({ currentUser: alex, payload: multiParticipantPayload({ users, allocations: [30000, 30000, 30000] }), key: "non-group-multi-settle-create" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const view = await fetchLedger(bhanu, users);
    const suggestion = view.suggestedSettlements.find((item) => String(item.fromMemberId) === String(bhanu.user._id));
    assert.ok(suggestion);
    assert.equal(String(suggestion.toMemberId), String(alex.user._id));
    assert.equal(suggestion.amountPaise, 30000);

    const payment = await request(app).post(`/api/v1/direct/ledger/${ledgerSlug(users)}/settlements`)
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "non-group-multi-settle-1")
        .send({ toMemberId: String(alex.user._id), amountPaise: 30000 });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));

    const after = await fetchLedger(alex, users);
    const afterBalances = new Map(after.balances.map((item) => [String(item.memberId), item.balancePaise]));
    assert.equal(afterBalances.get(String(bhanu.user._id)), 0);
    assert.equal(afterBalances.get(String(alex.user._id)), 30000);
    assert.equal(afterBalances.get(String(tester.user._id)), -30000);
    assert.equal(after.settlements.length, 1);
});

test("multi-person correction preserves the participant set and replaces shares atomically", async () => {
    const alex = await createUser("Alex Correct", "alex.correct.multi@example.com");
    const bhanu = await createUser("Bhanu Correct", "bhanu.correct.multi@example.com");
    const tester = await createUser("Tester Correct", "tester.correct.multi@example.com");
    const users = [alex, bhanu, tester];
    const original = await createExpense({ currentUser: alex, payload: multiParticipantPayload({ users, allocations: [30000, 30000, 30000] }), key: "non-group-multi-correct-create" });
    const expenseId = original.body.data.expense._id;
    const correction = await request(app).post(`/api/v1/direct/ledger/${ledgerSlug(users)}/expenses/${expenseId}/correct`)
        .set("Authorization", alex.authorization)
        .set("Idempotency-Key", "non-group-multi-correct-1")
        .send({
            reason: "Corrected the split allocation",
            replacement: {
                participantIds: users.map((item) => String(item.user._id)).sort(),
                description: "Corrected shared dinner", totalPaise: 90000, paidBy: String(alex.user._id), splitType: "custom",
                participants: [
                    { memberId: String(alex.user._id), amountPaise: 40000 },
                    { memberId: String(bhanu.user._id), amountPaise: 30000 },
                    { memberId: String(tester.user._id), amountPaise: 20000 }
                ]
            }
        });
    assert.equal(correction.status, 201, JSON.stringify(correction.body));
    assert.equal((await DirectExpense.findById(expenseId)).status, "reversed");
    assert.equal(correction.body.data.replacementExpense.participants.length, 3);
    const ledger = await fetchLedger(alex, users);
    assert.equal(ledger.expenses.filter((expense) => expense.status === "active").length, 1);
    assert.equal(ledger.currentBalancePaise, 50000);
});

test("multi-person deletion appends compensation and keeps the participant-set ledger auditable", async () => {
    const alex = await createUser("Alex Delete", "alex.delete.multi@example.com");
    const bhanu = await createUser("Bhanu Delete", "bhanu.delete.multi@example.com");
    const tester = await createUser("Tester Delete", "tester.delete.multi@example.com");
    const users = [alex, bhanu, tester];
    const created = await createExpense({ currentUser: alex, payload: multiParticipantPayload({ users, allocations: [30000, 30000, 30000] }), key: "non-group-multi-delete-create" });
    const expenseId = created.body.data.expense._id;
    const response = await request(app).post(`/api/v1/direct/ledger/${ledgerSlug(users)}/expenses/${expenseId}/delete`)
        .set("Authorization", alex.authorization)
        .set("Idempotency-Key", "non-group-multi-delete-1")
        .send({ reason: "Wrong participants" });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal((await DirectExpense.findById(expenseId)).status, "deleted");
    assert.equal(await DirectLedgerEntry.countDocuments({ pairKey: created.body.data.expense.pairKey, referenceType: "expense_deletion" }), 3);
    const ledger = await fetchLedger(alex, users);
    assert.equal(ledger.currentBalancePaise, 0);
});

test("non-group expenses reject mismatched participants, outside payers and more than 20 members", async () => {
    const alex = await createUser("Alex Validate", "alex.validate@example.com");
    const bhanu = await createUser("Bhanu Validate", "bhanu.validate@example.com");
    const tester = await createUser("Tester Validate", "tester.validate@example.com");
    const stranger = await createUser("Stranger Validate", "stranger.validate@example.com");
    const payload = multiParticipantPayload({ users: [alex, bhanu, tester], totalPaise: 9000, allocations: [3000, 3000, 3000] });

    const mismatch = await createExpense({ currentUser: alex, payload: { ...payload, participants: payload.participants.slice(0, 2) }, key: "non-group-mismatch-1" });
    assert.equal(mismatch.status, 400);
    const outsidePayer = await createExpense({ currentUser: alex, payload: { ...payload, paidBy: String(stranger.user._id) }, key: "non-group-outside-payer" });
    assert.equal(outsidePayer.status, 400);

    const tooManyIds = [String(alex.user._id), ...Array.from({ length: 20 }, () => new mongoose.Types.ObjectId().toString())].sort();
    const tooMany = await createExpense({
        currentUser: alex,
        payload: { ...payload, participantIds: tooManyIds, participants: tooManyIds.map((memberId) => ({ memberId })) },
        key: "non-group-too-many-members"
    });
    assert.equal(tooMany.status, 400);
});

test("participant-set IDs are canonicalized so ObjectId casing cannot create duplicate ledgers", async () => {
    const alex = await createUser("Alex Canonical", "alex.canonical@example.com");
    const bhanu = await createUser("Bhanu Canonical", "bhanu.canonical@example.com");
    const users = [alex, bhanu];
    const first = await createExpense({
        currentUser: alex,
        payload: multiParticipantPayload({ users, totalPaise: 10000, allocations: [5000, 5000] }),
        key: "non-group-canonical-lower"
    });
    const upperPayload = multiParticipantPayload({ users, totalPaise: 20000, allocations: [10000, 10000] });
    upperPayload.participantIds = upperPayload.participantIds.map((id) => id.toUpperCase());
    upperPayload.paidBy = upperPayload.paidBy.toUpperCase();
    upperPayload.participants = upperPayload.participants.map((item) => ({ ...item, memberId: item.memberId.toUpperCase() }));
    const second = await createExpense({ currentUser: alex, payload: upperPayload, key: "non-group-canonical-upper" });

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(first.body.data.expense.pairKey, second.body.data.expense.pairKey);
    assert.equal(await DirectPair.countDocuments({}), 1);
    assert.equal(await DirectExpense.countDocuments({}), 2);
});
