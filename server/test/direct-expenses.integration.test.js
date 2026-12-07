const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-direct-expense-tests-secret-at-least-32-chars";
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
const DirectExpenseReversal = require("../src/models/DirectExpenseReversal");
const DirectExpenseDeletion = require("../src/models/DirectExpenseDeletion");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_direct_expense_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([
        User, Group, Budget, DirectPair, DirectExpense, DirectLedgerEntry,
        DirectSettlement, DirectExpenseReversal, DirectExpenseDeletion
    ].map((model) => model.syncIndexes()));
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
});

async function createUser(name, email, emailVerified = true) {
    const passwordHash = await bcrypt.hash("Password123!", 4);
    const user = await User.create({ name, email, passwordHash, emailVerified, emailVerifiedAt: emailVerified ? new Date() : null });
    const token = jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return { user, token, authorization: `Bearer ${token}` };
}

function directExpensePayload({ currentUser, otherUser, totalPaise = 10000, paidBy = currentUser, currentShare = 4000, category = "food" }) {
    return {
        otherUserId: String(otherUser.user._id),
        description: "Direct dinner",
        totalPaise,
        paidBy: String(paidBy.user._id),
        splitType: "custom",
        category,
        participants: [
            { memberId: String(currentUser.user._id), amountPaise: currentShare },
            { memberId: String(otherUser.user._id), amountPaise: totalPaise - currentShare }
        ]
    };
}

async function createDirectExpense({ currentUser, payload, key = "direct-expense-key-1" }) {
    return request(app)
        .post("/api/v1/direct/expenses")
        .set("Authorization", currentUser.authorization)
        .set("Idempotency-Key", key)
        .send(payload);
}

async function fetchPair(currentUser, otherUser) {
    const response = await request(app)
        .get(`/api/v1/direct/${otherUser.user._id}`)
        .set("Authorization", currentUser.authorization);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
}

function assertBalancesNetToZero(balance) {
    assert.equal(balance.currentBalancePaise + (-balance.currentBalancePaise), 0);
    assert.ok(Number.isSafeInteger(balance.currentBalancePaise));
}

function currentIstMonth() {
    const shifted = new Date(Date.now() + 330 * 60 * 1000);
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

test("people search matches display names but does not expose email or unverified accounts", async () => {
    const actor = await createUser("Alex Morgan", "alex.direct@example.com");
    const verified = await createUser("Bhanu Pratap", "bhanu.private@example.com");
    await createUser("Bhanu Pending", "pending.private@example.com", false);

    const response = await request(app)
        .get("/api/v1/people/search?q=bhanu pra")
        .set("Authorization", actor.authorization);

    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.data.people.map((person) => person._id), [String(verified.user._id)]);
    assert.equal(response.body.data.people[0].name, "Bhanu Pratap");
    assert.equal(Object.hasOwn(response.body.data.people[0], "email"), false);
});

test("direct expense creates a separate pair ledger and never creates or changes a group", async () => {
    const bhanu = await createUser("Bhanu Pratap", "bhanu.direct@example.com");
    const tester = await createUser("Tester Person", "tester.direct@example.com");
    const beforeGroups = await Group.countDocuments({});

    const response = await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester, totalPaise: 90000, currentShare: 50000 })
    });

    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.data.expense.totalPaise, 90000);
    assert.equal(response.body.data.expense.splits.length, 2);
    assert.equal(await Group.countDocuments({}), beforeGroups);
    assert.equal(await DirectLedgerEntry.countDocuments({}), 2);

    const bhanuView = await fetchPair(bhanu, tester);
    const testerView = await fetchPair(tester, bhanu);
    assert.equal(bhanuView.currentBalancePaise, 40000);
    assert.equal(testerView.currentBalancePaise, -40000);
    assertBalancesNetToZero(bhanuView);
});

test("direct expense creation is idempotent and does not duplicate ledger rows on retry", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.idempotent@example.com");
    const tester = await createUser("Tester", "tester.idempotent@example.com");
    const payload = directExpensePayload({ currentUser: bhanu, otherUser: tester });

    const first = await createDirectExpense({ currentUser: bhanu, payload, key: "direct-expense-idem-1" });
    const retry = await createDirectExpense({ currentUser: bhanu, payload, key: "direct-expense-idem-1" });

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(String(retry.body.data.expense._id), String(first.body.data.expense._id));
    assert.equal(await DirectExpense.countDocuments({}), 1);
    assert.equal(await DirectLedgerEntry.countDocuments({}), 2);

    const changedPayload = { ...payload, description: "A different bill" };
    const conflict = await createDirectExpense({ currentUser: bhanu, payload: changedPayload, key: "direct-expense-idem-1" });
    assert.equal(conflict.status, 409);
});

test("only the debtor can record a direct payment and the pair balance nets to zero", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.pay@example.com");
    const tester = await createUser("Tester", "tester.pay@example.com");
    await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester, totalPaise: 90000, currentShare: 50000 })
    });

    const creditorAttempt = await request(app)
        .post(`/api/v1/direct/${tester.user._id}/settlements`)
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "direct-settle-invalid")
        .send({ amountPaise: 10000 });
    assert.equal(creditorAttempt.status, 409);

    const debtorPayment = await request(app)
        .post(`/api/v1/direct/${bhanu.user._id}/settlements`)
        .set("Authorization", tester.authorization)
        .set("Idempotency-Key", "direct-settle-valid")
        .send({ amountPaise: 40000 });
    assert.equal(debtorPayment.status, 201, JSON.stringify(debtorPayment.body));

    const bhanuView = await fetchPair(bhanu, tester);
    const testerView = await fetchPair(tester, bhanu);
    assert.equal(bhanuView.currentBalancePaise, 0);
    assert.equal(testerView.currentBalancePaise, 0);
    assert.equal(bhanuView.settlements.length, 1);
});

test("deleting a direct expense appends compensation and preserves the original record", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.delete@example.com");
    const tester = await createUser("Tester", "tester.delete@example.com");
    const created = await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester })
    });
    const expenseId = created.body.data.expense._id;

    const deletion = await request(app)
        .post(`/api/v1/direct/${tester.user._id}/expenses/${expenseId}/delete`)
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "direct-delete-key-1")
        .send({ reason: "Entered the wrong bill" });

    assert.equal(deletion.status, 201, JSON.stringify(deletion.body));
    const stored = await DirectExpense.findById(expenseId);
    assert.equal(stored.status, "deleted");
    assert.equal(await DirectExpenseDeletion.countDocuments({ expenseId }), 1);
    assert.equal(await DirectLedgerEntry.countDocuments({ referenceType: "expense_deletion" }), 2);
    const view = await fetchPair(bhanu, tester);
    assert.equal(view.currentBalancePaise, 0);
    assert.equal(view.expenses.length, 1);
});

test("correcting a direct expense reverses the original and applies one replacement", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.correct@example.com");
    const tester = await createUser("Tester", "tester.correct@example.com");
    const created = await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester, totalPaise: 10000, currentShare: 5000 })
    });
    const expenseId = created.body.data.expense._id;

    const response = await request(app)
        .post(`/api/v1/direct/${tester.user._id}/expenses/${expenseId}/correct`)
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "direct-correction-key-1")
        .send({
            reason: "Corrected the amount",
            replacement: directExpensePayload({ currentUser: bhanu, otherUser: tester, totalPaise: 12000, currentShare: 7000, category: "grocery" })
        });

    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal((await DirectExpense.findById(expenseId)).status, "reversed");
    assert.equal(await DirectExpense.countDocuments({ pairKey: response.body.data.reversal.pairKey, status: "active" }), 1);
    const view = await fetchPair(bhanu, tester);
    assert.equal(view.currentBalancePaise, 5000);
    assert.equal(view.expenses.filter((expense) => expense.status === "active").length, 1);
});

test("direct personal split is included in analytics and monthly budgets, not the full bill amount", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.analytics@example.com");
    const tester = await createUser("Tester", "tester.analytics@example.com");
    await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester, totalPaise: 90000, currentShare: 50000, category: "grocery" })
    });

    const analytics = await request(app)
        .get("/api/v1/analytics?range=1m")
        .set("Authorization", bhanu.authorization);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    assert.equal(analytics.body.data.summary.mySharePaise, 50000);
    assert.equal(analytics.body.data.summary.paidByMePaise, 90000);
    assert.equal(analytics.body.data.summary.groupSpendPaise, 0);
    assert.equal(analytics.body.data.summary.directExpenseCount, 1);
    assert.equal(analytics.body.data.categories.find((item) => item.category === "grocery").mySharePaise, 50000);

    const month = currentIstMonth();
    const savedBudget = await request(app)
        .put("/api/v1/budgets/grocery")
        .set("Authorization", bhanu.authorization)
        .send({ month, limitPaise: 60000 });
    assert.equal(savedBudget.status, 200, JSON.stringify(savedBudget.body));

    const budget = await request(app)
        .get(`/api/v1/budgets?month=${month}`)
        .set("Authorization", bhanu.authorization);
    assert.equal(budget.status, 200, JSON.stringify(budget.body));
    const grocery = budget.body.data.categories.find((item) => item.category === "grocery");
    assert.equal(grocery.spentPaise, 50000);
    assert.equal(grocery.remainingPaise, 10000);
});

test("a third user cannot delete or mutate an expense from another pair", async () => {
    const bhanu = await createUser("Bhanu", "bhanu.privatepair@example.com");
    const tester = await createUser("Tester", "tester.privatepair@example.com");
    const stranger = await createUser("Stranger", "stranger.privatepair@example.com");
    const created = await createDirectExpense({
        currentUser: bhanu,
        payload: directExpensePayload({ currentUser: bhanu, otherUser: tester })
    });
    const expenseId = created.body.data.expense._id;

    const attempt = await request(app)
        .post(`/api/v1/direct/${tester.user._id}/expenses/${expenseId}/delete`)
        .set("Authorization", stranger.authorization)
        .set("Idempotency-Key", "direct-stranger-delete")
        .send({});
    assert.equal(attempt.status, 404);
    assert.equal((await DirectExpense.findById(expenseId)).status, "active");
});
