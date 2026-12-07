const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-expense-search-test-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const Expense = require("../src/models/Expense");
const DirectPair = require("../src/models/DirectPair");
const DirectExpense = require("../src/models/DirectExpense");
const DirectLedgerEntry = require("../src/models/DirectLedgerEntry");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_expense_search_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([User, Group, Expense, DirectPair, DirectExpense, DirectLedgerEntry].map((model) => model.syncIndexes()));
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

async function createGroup(owner, members = []) {
    const response = await request(app).post("/api/v1/groups")
        .set("Authorization", owner.authorization)
        .send({ name: "Expense Search Group", memberIds: members.map((item) => String(item.user._id)) });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.data.group._id;
}

async function createGroupExpense({ groupId, owner, description, totalPaise, paidBy, splits, category, key }) {
    return request(app).post(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", owner.authorization)
        .set("Idempotency-Key", key)
        .send({
            description,
            totalPaise,
            paidBy: String(paidBy.user._id),
            splitType: "custom",
            category,
            participants: splits.map((item) => ({ memberId: String(item.user._id), amountPaise: item.amountPaise }))
        });
}

function directPayload(users, { description, totalPaise, category }) {
    const share = Math.floor(totalPaise / users.length);
    const allocations = users.map((_, index) => index === users.length - 1 ? totalPaise - share * (users.length - 1) : share);
    return {
        participantIds: users.map((item) => String(item.user._id)).sort(),
        description,
        totalPaise,
        paidBy: String(users[0].user._id),
        splitType: "custom",
        category,
        participants: users.map((item, index) => ({ memberId: String(item.user._id), amountPaise: allocations[index] }))
    };
}

function directLedgerSlug(users) {
    return users.map((item) => String(item.user._id)).sort().join(".");
}

test("group expense search filters by description, payer, participant, category, amount, date and sort", async () => {
    const owner = await createUser("Bhanu Owner", "bhanu.owner.search@example.com");
    const aarav = await createUser("Aarav Sharma", "aarav.search@example.com");
    const rahul = await createUser("Rahul Verma", "rahul.search@example.com");
    const outsider = await createUser("Outside Member", "outside.search@example.com");
    const groupId = await createGroup(owner, [aarav, rahul]);

    const taxi = await createGroupExpense({
        groupId, owner, description: "Airport taxi", totalPaise: 12000, paidBy: aarav,
        splits: [{ user: owner.user, amountPaise: 6000 }, { user: aarav.user, amountPaise: 6000 }],
        category: "transport", key: "search-group-taxi-01"
    });
    const dinner = await createGroupExpense({
        groupId, owner, description: "Dinner buffet", totalPaise: 42000, paidBy: owner,
        splits: [{ user: owner.user, amountPaise: 21000 }, { user: rahul.user, amountPaise: 21000 }],
        category: "food", key: "search-group-dinner-01"
    });
    const dessert = await createGroupExpense({
        groupId, owner, description: "Desert snacks", totalPaise: 8000, paidBy: owner,
        splits: [{ user: owner.user, amountPaise: 4000 }, { user: rahul.user, amountPaise: 4000 }],
        category: "food", key: "search-group-desert-01"
    });
    assert.equal(taxi.status, 201, JSON.stringify(taxi.body));
    assert.equal(dinner.status, 201, JSON.stringify(dinner.body));
    assert.equal(dessert.status, 201, JSON.stringify(dessert.body));

    const descriptionSuggestions = await request(app).get(`/api/v1/groups/${groupId}/expenses/suggestions?q=d`)
        .set("Authorization", owner.authorization);
    assert.equal(descriptionSuggestions.status, 200, JSON.stringify(descriptionSuggestions.body));
    assert.deepEqual(descriptionSuggestions.body.data.suggestions, ["Desert snacks", "Dinner buffet"]);

    const outsiderSuggestions = await request(app).get(`/api/v1/groups/${groupId}/expenses/suggestions?q=d`)
        .set("Authorization", outsider.authorization);
    assert.equal(outsiderSuggestions.status, 403);

    const oldDate = new Date("2026-11-10T12:00:00.000Z");
    const taxiDate = new Date("2026-12-03T12:00:00.000Z");
    await Promise.all([
        Expense.updateOne({ _id: dinner.body.data.expense._id }, { $set: { createdAt: oldDate, status: "reversed" } }),
        Expense.updateOne({ _id: taxi.body.data.expense._id }, { $set: { createdAt: taxiDate }, $unset: { status: "" } })
    ]);

    const searchByDescription = await request(app).get(`/api/v1/groups/${groupId}/expenses?q=airport`)
        .set("Authorization", owner.authorization);
    assert.equal(searchByDescription.status, 200, JSON.stringify(searchByDescription.body));
    assert.equal(searchByDescription.body.data.pagination.total, 1);
    assert.equal(searchByDescription.body.data.expenses[0].description, "Airport taxi");

    const searchByPayerName = await request(app).get(`/api/v1/groups/${groupId}/expenses?q=Aarav`)
        .set("Authorization", owner.authorization);
    assert.equal(searchByPayerName.body.data.pagination.total, 1);
    assert.equal(searchByPayerName.body.data.expenses[0].description, "Airport taxi");

    const searchByParticipantName = await request(app).get(`/api/v1/groups/${groupId}/expenses?q=Rahul`)
        .set("Authorization", owner.authorization);
    assert.equal(searchByParticipantName.body.data.pagination.total, 2);
    assert.deepEqual(
        searchByParticipantName.body.data.expenses.map((expense) => expense.description).sort(),
        ["Desert snacks", "Dinner buffet"]
    );

    const combinedFilters = await request(app).get(`/api/v1/groups/${groupId}/expenses?category=transport&paidBy=${aarav.user._id}&minAmountPaise=10000&maxAmountPaise=15000&dateFrom=2026-12-01&dateTo=2026-12-31`)
        .set("Authorization", owner.authorization);
    assert.equal(combinedFilters.status, 200, JSON.stringify(combinedFilters.body));
    assert.equal(combinedFilters.body.data.pagination.total, 1);
    assert.equal(combinedFilters.body.data.expenses[0].description, "Airport taxi");

    const sorted = await request(app).get(`/api/v1/groups/${groupId}/expenses?sort=highest&limit=1`)
        .set("Authorization", owner.authorization);
    assert.equal(sorted.status, 200, JSON.stringify(sorted.body));
    assert.equal(sorted.body.data.expenses[0].description, "Dinner buffet");
    assert.equal(sorted.body.data.pagination.hasMore, true);

    const legacyActive = await request(app).get(`/api/v1/groups/${groupId}/expenses?status=active`)
        .set("Authorization", owner.authorization);
    assert.equal(legacyActive.status, 200, JSON.stringify(legacyActive.body));
    assert.equal(legacyActive.body.data.pagination.total, 2);
    assert.deepEqual(
        legacyActive.body.data.expenses.map((expense) => expense.description).sort(),
        ["Airport taxi", "Desert snacks"]
    );

    const reversed = await request(app).get(`/api/v1/groups/${groupId}/expenses?status=reversed`)
        .set("Authorization", owner.authorization);
    assert.equal(reversed.body.data.pagination.total, 1);
    assert.equal(reversed.body.data.expenses[0].description, "Dinner buffet");

    const invalidFilter = await request(app).get(`/api/v1/groups/${groupId}/expenses?paidBy=${outsider.user._id}`)
        .set("Authorization", owner.authorization);
    assert.equal(invalidFilter.status, 400, JSON.stringify(invalidFilter.body));
});

test("non-group expense search is scoped to the exact participant-set ledger", async () => {
    const bhanu = await createUser("Bhanu Direct", "bhanu.direct.search@example.com");
    const aarav = await createUser("Aarav Direct", "aarav.direct.search@example.com");
    const rahul = await createUser("Rahul Direct", "rahul.direct.search@example.com");
    const outsider = await createUser("Outside User", "outside.direct.search@example.com");
    const users = [bhanu, aarav, rahul];

    const created = await request(app).post("/api/v1/direct/expenses")
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "search-direct-expense-01")
        .send(directPayload(users, { description: "Shared grocery run", totalPaise: 18000, category: "grocery" }));
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const dinner = await request(app).post("/api/v1/direct/expenses")
        .set("Authorization", bhanu.authorization)
        .set("Idempotency-Key", "search-direct-dinner-01")
        .send(directPayload(users, { description: "Dinner at hotel", totalPaise: 24000, category: "food" }));
    assert.equal(dinner.status, 201, JSON.stringify(dinner.body));

    const suggestions = await request(app).get(`/api/v1/direct/ledger/${directLedgerSlug(users)}/expenses/suggestions?q=D`)
        .set("Authorization", bhanu.authorization);
    assert.equal(suggestions.status, 200, JSON.stringify(suggestions.body));
    assert.deepEqual(suggestions.body.data.suggestions, ["Dinner at hotel"]);

    const list = await request(app).get(`/api/v1/direct/ledger/${directLedgerSlug(users)}/expenses?q=Rahul&category=grocery&minAmountPaise=15000&sort=highest`)
        .set("Authorization", bhanu.authorization);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.data.pagination.total, 1);
    assert.equal(list.body.data.expenses[0].description, "Shared grocery run");

    const forbidden = await request(app).get(`/api/v1/direct/ledger/${directLedgerSlug(users)}/expenses`)
        .set("Authorization", outsider.authorization);
    assert.equal(forbidden.status, 403);
});
