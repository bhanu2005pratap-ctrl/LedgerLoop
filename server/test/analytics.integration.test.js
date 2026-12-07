const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-analytics-test-secret-at-least-32-chars";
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
        dbName: "ledgerloop_analytics_integration",
        serverSelectionTimeoutMS: 15000
    });

    await Promise.all(
        [
            User,
            Group,
            Expense,
            ExpenseReversal,
            ExpenseDeletion,
            LedgerEntry,
            Settlement,
            GroupInvitation,
            GroupJoinLink,
            EmailVerificationToken
        ].map((model) => model.syncIndexes())
    );
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(
        Object.values(mongoose.connection.collections).map((collection) =>
            collection.deleteMany({})
        )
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
    const token = jwt.sign(
        { sub: String(user._id) },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
    );
    return { user, token, authorization: `Bearer ${token}` };
}

async function createGroupFixture() {
    const owner = await createUser("Owner", "owner.analytics@example.com");
    const member = await createUser("Member", "member.analytics@example.com");
    const other = await createUser("Other", "other.analytics@example.com");

    const group = await Group.create({
        name: "Analytics group",
        createdBy: owner.user._id,
        members: [
            { userId: owner.user._id, role: "owner", membershipStatus: "active" },
            { userId: member.user._id, role: "member", membershipStatus: "active" },
            { userId: other.user._id, role: "member", membershipStatus: "active" }
        ]
    });

    return { owner, member, other, groupId: String(group._id) };
}

function expensePayload({ description, paidBy, members, totalPaise, category }) {
    const payload = {
        description,
        totalPaise,
        paidBy: String(paidBy._id),
        splitType: "equal",
        participants: members.map((user) => ({ memberId: String(user._id) }))
    };
    if (category) payload.category = category;
    return payload;
}

async function createExpense({ groupId, actor, payload, key }) {
    return request(app)
        .post(`/api/v1/groups/${groupId}/expenses`)
        .set("Authorization", actor.authorization)
        .set("Idempotency-Key", key)
        .send(payload);
}

async function getAnalytics(actor, range = "all") {
    return request(app)
        .get(`/api/v1/analytics`)
        .query({ range })
        .set("Authorization", actor.authorization);
}

test("analytics count active expense shares, excluding reversals, deletions, corrected originals and settlements", async () => {
    const { owner, member, other, groupId } = await createGroupFixture();
    const members = [owner.user, member.user, other.user];

    const dinner = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-dinner-001",
        payload: expensePayload({
            description: "Dinner",
            paidBy: owner.user,
            members,
            totalPaise: 30000,
            category: "food"
        })
    });
    assert.equal(dinner.status, 201, JSON.stringify(dinner.body));

    const cab = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-cab-0001",
        payload: expensePayload({
            description: "Cab",
            paidBy: member.user,
            members,
            totalPaise: 15000,
            category: "transport"
        })
    });
    assert.equal(cab.status, 201, JSON.stringify(cab.body));

    const gifts = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-gifts-001",
        payload: expensePayload({
            description: "Gifts",
            paidBy: owner.user,
            members,
            totalPaise: 6000,
            category: "shopping"
        })
    });
    assert.equal(gifts.status, 201, JSON.stringify(gifts.body));
    const deletion = await request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${gifts.body.data.expense._id}/delete`)
        .set("Authorization", owner.authorization)
        .set("Idempotency-Key", "analytics-delete-001")
        .send({});
    assert.equal(deletion.status, 201, JSON.stringify(deletion.body));
    const deletedCategoryChange = await request(app)
        .patch(`/api/v1/groups/${groupId}/expenses/${gifts.body.data.expense._id}/category`)
        .set("Authorization", owner.authorization)
        .send({ category: "food" });
    assert.equal(deletedCategoryChange.status, 409);

    const trip = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-trip-0001",
        payload: expensePayload({
            description: "Old travel expense",
            paidBy: owner.user,
            members,
            totalPaise: 12000,
            category: "travel"
        })
    });
    assert.equal(trip.status, 201, JSON.stringify(trip.body));
    const reversal = await request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${trip.body.data.expense._id}/reverse`)
        .set("Authorization", owner.authorization)
        .set("Idempotency-Key", "analytics-reverse-001")
        .send({ reason: "Cancelled booking" });
    assert.equal(reversal.status, 201, JSON.stringify(reversal.body));
    const reversedCategoryChange = await request(app)
        .patch(`/api/v1/groups/${groupId}/expenses/${trip.body.data.expense._id}/category`)
        .set("Authorization", owner.authorization)
        .send({ category: "food" });
    assert.equal(reversedCategoryChange.status, 409);

    const original = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-correct-001",
        payload: expensePayload({
            description: "Original dinner",
            paidBy: owner.user,
            members,
            totalPaise: 9000,
            category: "food"
        })
    });
    assert.equal(original.status, 201, JSON.stringify(original.body));
    const correction = await request(app)
        .post(`/api/v1/groups/${groupId}/expenses/${original.body.data.expense._id}/correct`)
        .set("Authorization", owner.authorization)
        .set("Idempotency-Key", "analytics-corrected-001")
        .send({
            reason: "Correcting the final bill",
            replacement: {
                description: "Corrected dinner",
                totalPaise: 18000,
                paidBy: String(owner.user._id),
                splitType: "equal",
                participants: members.map((user) => ({ memberId: String(user._id) }))
            }
        });
    assert.equal(correction.status, 201, JSON.stringify(correction.body));

    // An actual settlement is recorded and changes balances, but is not spending.
    const settlement = await request(app)
        .post(`/api/v1/groups/${groupId}/settlements`)
        .set("Authorization", member.authorization)
        .set("Idempotency-Key", "analytics-settle-0001")
        .send({
            toMemberId: String(owner.user._id),
            amountPaise: 6000
        });
    assert.equal(settlement.status, 201, JSON.stringify(settlement.body));

    const response = await getAnalytics(owner);
    assert.equal(response.status, 200, JSON.stringify(response.body));

    const { summary, categories, groups, monthly } = response.body.data;
    assert.deepEqual(summary, {
        groupSpendPaise: 63000,
        mySharePaise: 21000,
        directExpenseCount: 0,
        paidByMePaise: 48000,
        activeExpenseCount: 3,
        joinedGroupCount: 1
    });

    const categoryMap = new Map(categories.map((item) => [item.category, item]));
    // The category chart reports this user's split only. The owner paid the
    // full food bills (48000 paise), but their personal share is only 16000.
    assert.equal(categoryMap.get("food").mySharePaise, 16000);
    assert.equal(categoryMap.get("food").myExpenseCount, 2);
    assert.equal(categoryMap.get("transport").mySharePaise, 5000);
    assert.equal(categoryMap.get("transport").myExpenseCount, 1);
    assert.equal(
        categories.reduce((sum, item) => sum + item.mySharePaise, 0),
        summary.mySharePaise
    );
    assert.equal("groupSpendPaise" in categoryMap.get("food"), false);
    assert.equal("paidByMePaise" in categoryMap.get("food"), false);
    assert.equal(categoryMap.has("accommodation"), false);
    assert.equal(categoryMap.has("shopping"), false);
    assert.equal(categoryMap.has("travel"), false);

    assert.equal(groups.length, 1);
    assert.equal(groups[0].groupId, groupId);
    assert.equal(groups[0].groupSpendPaise, 63000);
    assert.equal(groups[0].mySharePaise, 21000);
    assert.equal(monthly.reduce((sum, item) => sum + item.groupSpendPaise, 0), 63000);
    assert.equal(monthly.reduce((sum, item) => sum + item.mySharePaise, 0), 21000);

    // A different member sees their own split for the same categories, not
    // the full amount they may have paid for the group.
    const memberResponse = await getAnalytics(member);
    assert.equal(memberResponse.status, 200, JSON.stringify(memberResponse.body));
    const memberCategories = new Map(memberResponse.body.data.categories.map((item) => [item.category, item]));
    assert.equal(memberCategories.get("transport").mySharePaise, 5000);
    assert.equal(memberCategories.get("food").mySharePaise, 16000);
    assert.equal(
        memberResponse.body.data.categories.reduce((sum, item) => sum + item.mySharePaise, 0),
        memberResponse.body.data.summary.mySharePaise
    );
});


test("analytics periods use IST calendar month boundaries and all-time includes older active expenses", async () => {
    const { owner, member, other, groupId } = await createGroupFixture();
    const members = [owner.user, member.user, other.user];
    const currentExpense = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-current-001",
        payload: expensePayload({
            description: "Current expense",
            paidBy: owner.user,
            members,
            totalPaise: 6000,
            category: "food"
        })
    });
    assert.equal(currentExpense.status, 201, JSON.stringify(currentExpense.body));

    await Expense.create({
        groupId: new mongoose.Types.ObjectId(groupId),
        description: "Historical expense",
        totalPaise: 9000,
        paidBy: owner.user._id,
        splitType: "equal",
        category: "travel",
        splits: members.map((user) => ({
            memberId: user._id,
            amountPaise: 3000
        })),
        createdBy: owner.user._id,
        idempotencyKey: "analytics-historical-001",
        requestHash: "historical-analytics-fixture",
        status: "active",
        createdAt: new Date("2024-01-15T06:00:00.000Z"),
        updatedAt: new Date("2024-01-15T06:00:00.000Z")
    });

    const recent = await getAnalytics(owner, "3m");
    assert.equal(recent.status, 200, JSON.stringify(recent.body));
    assert.equal(recent.body.data.summary.groupSpendPaise, 6000);
    assert.equal(recent.body.data.summary.mySharePaise, 2000);

    const allTime = await getAnalytics(owner, "all");
    assert.equal(allTime.status, 200, JSON.stringify(allTime.body));
    assert.equal(allTime.body.data.summary.groupSpendPaise, 15000);
    assert.equal(allTime.body.data.summary.mySharePaise, 5000);
    assert.equal(allTime.body.data.monthly.reduce((sum, item) => sum + item.groupSpendPaise, 0), 15000);
});

test("expense categories default to Uncategorized and can be changed without affecting balances", async () => {
    const { owner, member, other, groupId } = await createGroupFixture();
    const created = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-default-001",
        payload: expensePayload({
            description: "Shared cost",
            paidBy: owner.user,
            members: [owner.user, member.user, other.user],
            totalPaise: 15000
        })
    });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    const expenseId = created.body.data.expense._id;
    assert.equal(created.body.data.expense.category, "uncategorized");

    const beforeBalancesResponse = await request(app)
        .get(`/api/v1/groups/${groupId}/balances`)
        .set("Authorization", owner.authorization);
    assert.equal(beforeBalancesResponse.status, 200);
    const beforeBalances = beforeBalancesResponse.body.data.balances
        .map((item) => [String(item.memberId), item.balancePaise])
        .sort(([a], [b]) => a.localeCompare(b));

    const beforeAnalytics = await getAnalytics(owner);
    assert.equal(beforeAnalytics.status, 200, JSON.stringify(beforeAnalytics.body));
    assert.equal(beforeAnalytics.body.data.categories[0].category, "uncategorized");

    const forbidden = await request(app)
        .patch(`/api/v1/groups/${groupId}/expenses/${expenseId}/category`)
        .set("Authorization", member.authorization)
        .send({ category: "food" });
    assert.equal(forbidden.status, 403);

    const updated = await request(app)
        .patch(`/api/v1/groups/${groupId}/expenses/${expenseId}/category`)
        .set("Authorization", owner.authorization)
        .send({ category: "other" });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.data.expense.category, "other");

    const afterBalancesResponse = await request(app)
        .get(`/api/v1/groups/${groupId}/balances`)
        .set("Authorization", owner.authorization);
    assert.equal(afterBalancesResponse.status, 200);
    const afterBalances = afterBalancesResponse.body.data.balances
        .map((item) => [String(item.memberId), item.balancePaise])
        .sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(afterBalances, beforeBalances);

    const analytics = await getAnalytics(owner);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    assert.equal(analytics.body.data.summary.groupSpendPaise, 15000);
    assert.equal(analytics.body.data.summary.mySharePaise, 5000);
    assert.equal(analytics.body.data.categories.length, 1);
    assert.equal(analytics.body.data.categories[0].category, "other");
});


test("legacy expenses without status or category are counted and month buckets follow IST boundaries", async () => {
    const { owner, member, other, groupId } = await createGroupFixture();
    const members = [owner.user, member.user, other.user];

    const now = new Date();
    const shiftedNow = new Date(now.getTime() + 330 * 60 * 1000);
    const currentIstMonthStart = new Date(Date.UTC(
        shiftedNow.getUTCFullYear(),
        shiftedNow.getUTCMonth(),
        1
    ) - 330 * 60 * 1000);
    const previousMonthLastMillisecond = new Date(currentIstMonthStart.getTime() - 1);

    // Insert a record in the final millisecond of the previous IST month,
    // bypassing Mongoose defaults to represent a legacy expense document.
    await Expense.collection.insertOne({
        groupId: new mongoose.Types.ObjectId(groupId),
        description: "Legacy expense without classification",
        totalPaise: 3000,
        paidBy: owner.user._id,
        splitType: "equal",
        splits: members.map((user) => ({ memberId: user._id, amountPaise: 1000 })),
        createdBy: owner.user._id,
        idempotencyKey: "analytics-legacy-no-status",
        requestHash: "legacy-expense-without-status-or-category",
        createdAt: previousMonthLastMillisecond,
        updatedAt: previousMonthLastMillisecond
    });

    const currentExpense = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-ist-current-001",
        payload: expensePayload({
            description: "Current IST month expense",
            paidBy: owner.user,
            members,
            totalPaise: 6000,
            category: "food"
        })
    });
    assert.equal(currentExpense.status, 201, JSON.stringify(currentExpense.body));

    const response = await getAnalytics(owner, "3m");
    assert.equal(response.status, 200, JSON.stringify(response.body));

    const { summary, categories, monthly } = response.body.data;
    assert.equal(summary.groupSpendPaise, 9000);
    assert.equal(summary.mySharePaise, 3000);
    assert.equal(summary.activeExpenseCount, 2);

    const categoryMap = new Map(categories.map((item) => [item.category, item]));
    assert.equal(categoryMap.get("uncategorized").mySharePaise, 1000);
    assert.equal(categoryMap.get("uncategorized").myExpenseCount, 1);

    const previousIstParts = new Date(previousMonthLastMillisecond.getTime() + 330 * 60 * 1000);
    const currentIstParts = new Date(currentIstMonthStart.getTime() + 330 * 60 * 1000);
    const previousMonthKey = `${previousIstParts.getUTCFullYear()}-${String(previousIstParts.getUTCMonth() + 1).padStart(2, "0")}`;
    const currentMonthKey = `${currentIstParts.getUTCFullYear()}-${String(currentIstParts.getUTCMonth() + 1).padStart(2, "0")}`;
    const monthlyMap = new Map(monthly.map((item) => [item.month, item]));

    assert.equal(monthlyMap.get(previousMonthKey)?.groupSpendPaise, 3000);
    assert.equal(monthlyMap.get(currentMonthKey)?.groupSpendPaise, 6000);
});


test("Grocery is accepted as a category and included in personal split totals", async () => {
    const { owner, member, other, groupId } = await createGroupFixture();
    const members = [owner.user, member.user, other.user];

    const grocery = await createExpense({
        groupId,
        actor: owner,
        key: "analytics-grocery-001",
        payload: expensePayload({
            description: "Weekly groceries",
            paidBy: owner.user,
            members,
            totalPaise: 12000,
            category: "grocery"
        })
    });

    assert.equal(grocery.status, 201, JSON.stringify(grocery.body));
    assert.equal(grocery.body.data.expense.category, "grocery");

    const analytics = await getAnalytics(owner);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));

    const groceryCategory = analytics.body.data.categories.find((item) => item.category === "grocery");
    assert.ok(groceryCategory, "Grocery category should appear in analytics");
    assert.equal(groceryCategory.mySharePaise, 4000);
    assert.equal(groceryCategory.myExpenseCount, 1);
    assert.equal(analytics.body.data.categories.reduce((sum, item) => sum + item.mySharePaise, 0), 4000);
});
