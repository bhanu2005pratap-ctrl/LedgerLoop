const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-budgets-test-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const Expense = require("../src/models/Expense");
const Budget = require("../src/models/Budget");

let replSet;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });

    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_budgets_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([User, Group, Expense, Budget].map((model) => model.syncIndexes()));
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
    return { user, authorization: `Bearer ${token}` };
}

async function createFixture() {
    const owner = await createUser("Budget Owner", "owner.budgets@example.com");
    const member = await createUser("Budget Member", "member.budgets@example.com");
    const group = await Group.create({
        name: "Budget group",
        createdBy: owner.user._id,
        members: [
            { userId: owner.user._id, role: "owner", membershipStatus: "active" },
            { userId: member.user._id, role: "member", membershipStatus: "active" }
        ]
    });
    return { owner, member, groupId: group._id };
}

async function addExpense({ groupId, owner, member, description, totalPaise, category, ownerSharePaise, status = "active", createdAt }) {
    const expense = {
        groupId,
        description,
        totalPaise,
        paidBy: owner.user._id,
        splitType: "custom",
        splits: [
            { memberId: owner.user._id, amountPaise: ownerSharePaise },
            { memberId: member.user._id, amountPaise: totalPaise - ownerSharePaise }
        ],
        createdBy: owner.user._id,
        idempotencyKey: `budget-expense-${new mongoose.Types.ObjectId()}`,
        requestHash: `budget-fixture-${description}`,
        ...(category ? { category } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(createdAt ? { createdAt, updatedAt: createdAt } : {})
    };
    return Expense.create(expense);
}

function getBudgets(actor, month = "2026-12") {
    return request(app)
        .get("/api/v1/budgets")
        .query({ month })
        .set("Authorization", actor.authorization);
}

function putBudget(actor, category, month, limitPaise) {
    return request(app)
        .put(`/api/v1/budgets/${category}`)
        .set("Authorization", actor.authorization)
        .send({ month, limitPaise });
}

test("budget progress uses only the user's active expense split across their active groups", async () => {
    const { owner, member, groupId } = await createFixture();
    const date = new Date("2026-12-02T12:00:00.000Z");

    await addExpense({
        groupId, owner, member, description: "Dinner", totalPaise: 90000,
        category: "food", ownerSharePaise: 50000, createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Food paid by other member", totalPaise: 10000,
        category: "food", ownerSharePaise: 3000, createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Groceries", totalPaise: 20000,
        category: "grocery", ownerSharePaise: 7000, createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Reversed dinner", totalPaise: 18000,
        category: "food", ownerSharePaise: 9000, status: "reversed", createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Deleted groceries", totalPaise: 12000,
        category: "grocery", ownerSharePaise: 4000, status: "deleted", createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Corrected original", totalPaise: 30000,
        category: "food", ownerSharePaise: 10000, status: "reversed", createdAt: date
    });
    await addExpense({
        groupId, owner, member, description: "Corrected replacement", totalPaise: 12000,
        category: "food", ownerSharePaise: 4000, createdAt: date
    });

    // This unrelated group is not part of the signed-in user's active groups.
    const outsider = await createUser("Outsider", "outsider.budgets@example.com");
    const outsiderGroup = await Group.create({
        name: "Not joined",
        createdBy: outsider.user._id,
        members: [{ userId: outsider.user._id, role: "owner", membershipStatus: "active" }]
    });
    await Expense.create({
        groupId: outsiderGroup._id,
        description: "Outsider expense",
        totalPaise: 500000,
        paidBy: outsider.user._id,
        splitType: "equal",
        splits: [{ memberId: outsider.user._id, amountPaise: 500000 }],
        createdBy: outsider.user._id,
        idempotencyKey: "outsider-budget-expense-001",
        requestHash: "outsider-budget-expense-hash",
        category: "food",
        status: "active",
        createdAt: date,
        updatedAt: date
    });

    const foodBudget = await putBudget(owner, "food", "2026-12", 55000);
    assert.equal(foodBudget.status, 200, JSON.stringify(foodBudget.body));
    const groceryBudget = await putBudget(owner, "grocery", "2026-12", 10000);
    assert.equal(groceryBudget.status, 200, JSON.stringify(groceryBudget.body));

    const response = await getBudgets(owner);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { summary, categories } = response.body.data;
    const categoryMap = new Map(categories.map((item) => [item.category, item]));

    // Food = 500 + 30 + 40 = ₹570 personal share, not ₹1,120 paid/group spend.
    assert.equal(categoryMap.get("food").spentPaise, 57000);
    assert.equal(categoryMap.get("food").expenseCount, 3);
    assert.equal(categoryMap.get("food").limitPaise, 55000);
    assert.equal(categoryMap.get("food").status, "over");
    assert.equal(categoryMap.get("food").remainingPaise, -2000);

    assert.equal(categoryMap.get("grocery").spentPaise, 7000);
    assert.equal(categoryMap.get("grocery").expenseCount, 1);
    assert.equal(categoryMap.get("grocery").status, "within");

    assert.equal(summary.totalPersonalSpendPaise, 64000);
    assert.equal(summary.totalBudgetPaise, 65000);
    assert.equal(summary.spentAgainstBudgetsPaise, 64000);
    assert.equal(summary.remainingPaise, 3000);
    assert.equal(summary.overBudgetPaise, 2000);
    assert.equal(summary.overBudgetCount, 1);

    // The same expenses use different split allocations for the other member.
    const memberResponse = await getBudgets(member);
    assert.equal(memberResponse.status, 200, JSON.stringify(memberResponse.body));
    const memberFood = memberResponse.body.data.categories.find((item) => item.category === "food");
    assert.equal(memberFood.spentPaise, 55000);
    assert.equal(memberFood.limitPaise, null);
});

test("budgets are private, month-and-category unique, and editable without duplicates", async () => {
    const { owner, member } = await createFixture();

    const first = await putBudget(owner, "grocery", "2026-12", 250000);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const update = await putBudget(owner, "grocery", "2026-12", 300000);
    assert.equal(update.status, 200, JSON.stringify(update.body));
    assert.equal(update.body.data.budget.limitPaise, 300000);
    assert.equal(await Budget.countDocuments({ userId: owner.user._id, month: "2026-12", category: "grocery" }), 1);

    const otherUserBudgets = await getBudgets(member);
    assert.equal(otherUserBudgets.status, 200);
    assert.equal(otherUserBudgets.body.data.categories.length, 0);

    const invalidCategory = await putBudget(owner, "made-up", "2026-12", 10000);
    assert.equal(invalidCategory.status, 400);
    const invalidAmount = await putBudget(owner, "food", "2026-12", 0);
    assert.equal(invalidAmount.status, 400);
    const invalidMonth = await putBudget(owner, "food", "2026-13", 10000);
    assert.equal(invalidMonth.status, 400);

    const deleted = await request(app)
        .delete("/api/v1/budgets/grocery")
        .query({ month: "2026-12" })
        .set("Authorization", owner.authorization);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(await Budget.countDocuments({ userId: owner.user._id, month: "2026-12", category: "grocery" }), 0);
});

test("budget spending uses inclusive-start exclusive-end IST month boundaries", async () => {
    const { owner, member, groupId } = await createFixture();
    const atPreviousMonthEnd = new Date("2026-11-30T18:29:59.999Z");
    const atDecemberStart = new Date("2026-11-30T18:30:00.000Z");
    const atDecemberEnd = new Date("2026-12-31T18:29:59.999Z");
    const atJanuaryStart = new Date("2026-12-31T18:30:00.000Z");

    await addExpense({ groupId, owner, member, description: "Previous month", totalPaise: 9000, category: "food", ownerSharePaise: 3000, createdAt: atPreviousMonthEnd });
    await addExpense({ groupId, owner, member, description: "December start", totalPaise: 12000, category: "food", ownerSharePaise: 4000, createdAt: atDecemberStart });
    await addExpense({ groupId, owner, member, description: "December end", totalPaise: 15000, category: "food", ownerSharePaise: 5000, createdAt: atDecemberEnd });
    await addExpense({ groupId, owner, member, description: "January start", totalPaise: 21000, category: "food", ownerSharePaise: 7000, createdAt: atJanuaryStart });

    const december = await getBudgets(owner, "2026-12");
    assert.equal(december.status, 200, JSON.stringify(december.body));
    assert.equal(december.body.data.summary.totalPersonalSpendPaise, 9000);

    const november = await getBudgets(owner, "2026-11");
    assert.equal(november.status, 200, JSON.stringify(november.body));
    assert.equal(november.body.data.summary.totalPersonalSpendPaise, 3000);

    const january = await getBudgets(owner, "2027-01");
    assert.equal(january.status, 200, JSON.stringify(january.body));
    assert.equal(january.body.data.summary.totalPersonalSpendPaise, 7000);
});

test("budget routes require authentication", async () => {
    const response = await request(app).get("/api/v1/budgets").query({ month: "2026-12" });
    assert.equal(response.status, 401);
});
