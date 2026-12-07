const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "ledgerloop-notification-test-secret-at-least-32-chars";
process.env.JWT_EXPIRES_IN = "1h";
process.env.CLIENT_ORIGIN = "http://localhost:5173";
process.env.APP_BASE_URL = "http://localhost:5173";

const app = require("../src/app");
const User = require("../src/models/User");
const Group = require("../src/models/Group");
const GroupInvitation = require("../src/models/GroupInvitation");
const GroupJoinLink = require("../src/models/GroupJoinLink");
const Expense = require("../src/models/Expense");
const ExpenseReversal = require("../src/models/ExpenseReversal");
const ExpenseDeletion = require("../src/models/ExpenseDeletion");
const LedgerEntry = require("../src/models/LedgerEntry");
const Settlement = require("../src/models/Settlement");
const DirectExpense = require("../src/models/DirectExpense");
const DirectPair = require("../src/models/DirectPair");
const DirectLedgerEntry = require("../src/models/DirectLedgerEntry");
const DirectExpenseReversal = require("../src/models/DirectExpenseReversal");
const DirectExpenseDeletion = require("../src/models/DirectExpenseDeletion");
const DirectSettlement = require("../src/models/DirectSettlement");
const Budget = require("../src/models/Budget");
const Notification = require("../src/models/Notification");
const emailService = require("../src/services/emailService");
const { evaluateBudgetThresholdsForUser } = require("../src/services/budgetAlertService");
const { getIstMonthKey } = require("../src/services/personalSpendingService");

let replSet;
let sentMail = [];

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_notifications_integration",
        serverSelectionTimeoutMS: 15000
    });
    const models = [
        User, Group, GroupInvitation, GroupJoinLink, Expense, ExpenseReversal,
        ExpenseDeletion, LedgerEntry, Settlement, DirectExpense, DirectPair,
        DirectLedgerEntry, DirectExpenseReversal, DirectExpenseDeletion,
        DirectSettlement, Budget, Notification
    ];
    await Promise.all(models.map((model) => model.syncIndexes()));
});

after(async () => {
    emailService.resetTransporter();
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    sentMail = [];
    emailService.setTransporterForTests({
        async sendMail(message) {
            sentMail.push(message);
            return { messageId: `test-${sentMail.length}` };
        }
    });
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

async function createGroup(owner, members = []) {
    return Group.create({
        name: "Notification Test Group",
        createdBy: owner.user._id,
        members: [
            { userId: owner.user._id, role: "owner", membershipStatus: "active" },
            ...members.map((entry) => ({ userId: entry.user._id, role: "member", membershipStatus: "active" }))
        ]
    });
}

test("registered group invitation sends email and creates a private in-app notification", async () => {
    const inviter = await createUser("Bhanu", "bhanu.notify@example.com");
    const recipient = await createUser("Aarav", "aarav.notify@example.com");
    const group = await createGroup(inviter);

    const created = await request(app)
        .post(`/api/v1/groups/${group._id}/invitations`)
        .set("Authorization", inviter.authorization)
        .send({ email: recipient.user.email });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.data.delivery, { inApp: true, email: "sent" });
    assert.equal(sentMail.length, 1);
    assert.equal(sentMail[0].to, recipient.user.email);
    assert.match(sentMail[0].subject, /invited/i);
    assert.match(sentMail[0].text, /invite/i);

    const inbox = await request(app)
        .get("/api/v1/notifications")
        .set("Authorization", recipient.authorization);
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    assert.equal(inbox.body.data.unreadCount, 1);
    assert.equal(inbox.body.data.notifications.length, 1);
    assert.equal(inbox.body.data.notifications[0].type, "group_invitation");
    assert.equal(inbox.body.data.notifications[0].actionUrl, "/invitations");
    assert.equal(inbox.body.data.notifications[0].emailStatus, "sent");

    const read = await request(app)
        .patch(`/api/v1/notifications/${inbox.body.data.notifications[0]._id}/read`)
        .set("Authorization", recipient.authorization);
    assert.equal(read.status, 200);

    const refreshed = await request(app)
        .get("/api/v1/notifications")
        .set("Authorization", inviter.authorization);
    assert.equal(refreshed.body.data.notifications.length, 0, "another user's notifications must not be visible");
});

test("pre-registration invitation email appears in-app after the recipient signs up", async () => {
    const inviter = await createUser("Tester", "tester.notify@example.com");
    const group = await createGroup(inviter);
    const invitedEmail = "new.user.notify@example.com";

    const created = await request(app)
        .post(`/api/v1/groups/${group._id}/invitations`)
        .set("Authorization", inviter.authorization)
        .send({ email: invitedEmail });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.data.delivery, { inApp: false, email: "sent" });
    assert.equal(sentMail.length, 1);

    const recipient = await createUser("New User", invitedEmail);
    const invitationInbox = await request(app)
        .get("/api/v1/invitations/mine")
        .set("Authorization", recipient.authorization);
    assert.equal(invitationInbox.status, 200, JSON.stringify(invitationInbox.body));
    assert.equal(invitationInbox.body.data.invitations.length, 1);

    const notificationInbox = await request(app)
        .get("/api/v1/notifications")
        .set("Authorization", recipient.authorization);
    assert.equal(notificationInbox.status, 200, JSON.stringify(notificationInbox.body));
    assert.equal(notificationInbox.body.data.unreadCount, 1);
    assert.equal(notificationInbox.body.data.notifications[0].type, "group_invitation");
});

test("budget alerts fire once at 50, 90 and 100 percent using personal split shares", async () => {
    const user = await createUser("Budget User", "budget.notify@example.com");
    const friend = await createUser("Friend", "friend.notify@example.com");
    const group = await createGroup(friend, [user]);
    const month = getIstMonthKey();
    await Budget.create({ userId: user.user._id, month, category: "food", limitPaise: 10000 });

    async function addExpense(totalPaise, userSharePaise, key) {
        await Expense.create({
            groupId: group._id,
            description: "Budget alert expense",
            totalPaise,
            paidBy: friend.user._id,
            splitType: "custom",
            category: "food",
            splits: [
                { memberId: user.user._id, amountPaise: userSharePaise },
                { memberId: friend.user._id, amountPaise: totalPaise - userSharePaise }
            ],
            createdBy: friend.user._id,
            idempotencyKey: key,
            requestHash: key,
            status: "active",
            createdAt: new Date()
        });
    }

    await addExpense(6000, 3000, "budget-30");
    // Non-group spending contributes only this user's 2,000 paise share,
    // despite the full bill being 4,000 paise.
    await DirectExpense.create({
        pairKey: [String(user.user._id), String(friend.user._id)].sort().join(":"),
        participants: [user.user._id, friend.user._id],
        description: "Direct lunch",
        totalPaise: 4000,
        paidBy: friend.user._id,
        splitType: "custom",
        category: "food",
        splits: [
            { memberId: user.user._id, amountPaise: 2000 },
            { memberId: friend.user._id, amountPaise: 2000 }
        ],
        createdBy: friend.user._id,
        idempotencyKey: "budget-direct-share-20",
        requestHash: "budget-direct-share-20",
        status: "active",
        createdAt: new Date()
    });
    await evaluateBudgetThresholdsForUser(user.user._id);
    let rows = await Notification.find({ userId: user.user._id, type: "budget_threshold" }).lean();
    assert.deepEqual(rows.map((row) => row.metadata.threshold), [50]);

    await addExpense(8000, 4000, "budget-90");
    await evaluateBudgetThresholdsForUser(user.user._id);
    rows = await Notification.find({ userId: user.user._id, type: "budget_threshold" }).sort({ "metadata.threshold": 1 }).lean();
    assert.deepEqual(rows.map((row) => row.metadata.threshold), [50, 90]);

    await addExpense(2000, 1000, "budget-100");
    await evaluateBudgetThresholdsForUser(user.user._id);
    await evaluateBudgetThresholdsForUser(user.user._id);
    rows = await Notification.find({ userId: user.user._id, type: "budget_threshold" }).sort({ "metadata.threshold": 1 }).lean();
    assert.deepEqual(rows.map((row) => row.metadata.threshold), [50, 90, 100]);
    assert.equal(rows.length, 3, "re-evaluations must not duplicate threshold alerts");
    assert.equal(sentMail.length, 3, "one email per threshold stage");
    assert.ok(rows.every((row) => row.emailStatus === "sent"));
});

test("a single expense that jumps above 100 percent sends only the final threshold alert", async () => {
    const user = await createUser("Jump User", "jump.notify@example.com");
    const friend = await createUser("Payer", "payer.notify@example.com");
    const group = await createGroup(friend, [user]);
    const month = getIstMonthKey();
    await Budget.create({ userId: user.user._id, month, category: "travel", limitPaise: 10000 });
    await Expense.create({
        groupId: group._id,
        description: "Large travel expense",
        totalPaise: 24000,
        paidBy: friend.user._id,
        splitType: "custom",
        category: "travel",
        splits: [
            { memberId: user.user._id, amountPaise: 12000 },
            { memberId: friend.user._id, amountPaise: 12000 }
        ],
        createdBy: friend.user._id,
        idempotencyKey: "budget-jump-120",
        requestHash: "budget-jump-120",
        status: "active",
        createdAt: new Date()
    });

    await evaluateBudgetThresholdsForUser(user.user._id);
    let rows = await Notification.find({ userId: user.user._id, type: "budget_threshold" }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].metadata.threshold, 100);

    // If a correction/reversal drops spending later in the month, a subsequent
    // 50% re-crossing must not send a lower-stage alert after the 100% warning.
    await Expense.updateOne({ idempotencyKey: "budget-jump-120" }, { $set: { status: "reversed" } });
    await Expense.create({
        groupId: group._id,
        description: "Later travel expense",
        totalPaise: 10000,
        paidBy: friend.user._id,
        splitType: "custom",
        category: "travel",
        splits: [
            { memberId: user.user._id, amountPaise: 5000 },
            { memberId: friend.user._id, amountPaise: 5000 }
        ],
        createdBy: friend.user._id,
        idempotencyKey: "budget-after-reversal-50",
        requestHash: "budget-after-reversal-50",
        status: "active",
        createdAt: new Date()
    });
    await evaluateBudgetThresholdsForUser(user.user._id);
    rows = await Notification.find({ userId: user.user._id, type: "budget_threshold" }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].metadata.threshold, 100);
    assert.equal(sentMail.length, 1);
});

test("email failure does not roll back an invitation or remove its in-app notification", async () => {
    const inviter = await createUser("Owner", "owner.fail@example.com");
    const recipient = await createUser("Recipient", "recipient.fail@example.com");
    const group = await createGroup(inviter);
    emailService.setTransporterForTests({
        async sendMail() { throw new Error("SMTP unavailable"); }
    });

    const created = await request(app)
        .post(`/api/v1/groups/${group._id}/invitations`)
        .set("Authorization", inviter.authorization)
        .send({ email: recipient.user.email });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.delivery.email, "failed");
    assert.equal(await GroupInvitation.countDocuments({ groupId: group._id, status: "pending" }), 1);
    const notification = await Notification.findOne({ userId: recipient.user._id, type: "group_invitation" });
    assert.ok(notification);
    assert.equal(notification.emailStatus, "failed");
});

test("budget email failures keep the in-app alert and retry at most three times", async () => {
    const user = await createUser("Retry User", "retry.notify@example.com");
    const friend = await createUser("Retry Payer", "retry-payer.notify@example.com");
    const group = await createGroup(friend, [user]);
    const month = getIstMonthKey();
    await Budget.create({ userId: user.user._id, month, category: "shopping", limitPaise: 10000 });
    await Expense.create({
        groupId: group._id,
        description: "Shopping expense",
        totalPaise: 10000,
        paidBy: friend.user._id,
        splitType: "custom",
        category: "shopping",
        splits: [
            { memberId: user.user._id, amountPaise: 5000 },
            { memberId: friend.user._id, amountPaise: 5000 }
        ],
        createdBy: friend.user._id,
        idempotencyKey: "budget-email-failure",
        requestHash: "budget-email-failure",
        status: "active",
        createdAt: new Date()
    });

    emailService.setTransporterForTests({ async sendMail() { throw new Error("SMTP unavailable"); } });
    await evaluateBudgetThresholdsForUser(user.user._id);
    let notification = await Notification.findOne({ userId: user.user._id, type: "budget_threshold" });
    assert.ok(notification);
    assert.equal(notification.emailStatus, "failed");
    assert.equal(notification.emailAttempts, 1);

    notification.emailLastAttemptAt = new Date(Date.now() - 16 * 60 * 1000);
    await notification.save();
    sentMail = [];
    emailService.setTransporterForTests({
        async sendMail(message) { sentMail.push(message); return { messageId: "retry-success" }; }
    });

    const inbox = await request(app)
        .get("/api/v1/notifications")
        .set("Authorization", user.authorization);
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    notification = await Notification.findById(notification._id);
    assert.equal(notification.emailStatus, "sent");
    assert.equal(notification.emailAttempts, 2);
    assert.equal(sentMail.length, 1);
});
