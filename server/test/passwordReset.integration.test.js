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
const PasswordResetToken = require("../src/models/PasswordResetToken");
const emailService = require("../src/services/emailService");

const sentEmails = [];
emailService.setTransporterForTests({
    async sendMail(message) {
        sentEmails.push(message);
        return { messageId: `password-reset-test-${sentEmails.length}` };
    }
});

function extractResetToken(email) {
    const message = [...sentEmails].reverse().find((item) => item.to === email);
    assert.ok(message, `No password reset email was captured for ${email}.`);
    const match = String(message.text || "").match(/#token=([A-Za-z0-9_-]+)/);
    assert.ok(match, "Password reset token was not found in the captured email.");
    return decodeURIComponent(match[1]);
}

async function createVerifiedUser(email = "reset.user@example.com") {
    const user = await User.create({
        name: "Reset User",
        email,
        passwordHash: await bcrypt.hash("OldPassword123!", 4),
        emailVerified: true,
        emailVerifiedAt: new Date(),
        tokenVersion: 0
    });
    return user;
}

let replSet;
before(async () => {
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: "wiredTiger" },
        binary: { version: "7.0.14" }
    });
    await mongoose.connect(replSet.getUri(), {
        dbName: "ledgerloop_password_reset_integration",
        serverSelectionTimeoutMS: 15000
    });
    await Promise.all([User, PasswordResetToken].map((model) => model.syncIndexes()));
});

after(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
    emailService.resetTransporter();
});

beforeEach(async () => {
    sentEmails.length = 0;
    await Promise.all(
        Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({}))
    );
});

test("password reset is generic, single-use, updates password and invalidates old JWT sessions", async () => {
    const email = "reset.lifecycle@example.com";
    const user = await createVerifiedUser(email);

    const oldLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "OldPassword123!" });
    assert.equal(oldLogin.status, 200, JSON.stringify(oldLogin.body));
    const oldAccessToken = oldLogin.body.data.token;
    const oldMe = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${oldAccessToken}`);
    assert.equal(oldMe.status, 200);

    const forgot = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email });
    assert.equal(forgot.status, 202, JSON.stringify(forgot.body));
    assert.match(forgot.body.message, /If a verified LedgerLoop account exists/);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].subject, "Reset your LedgerLoop password");

    const rawToken = extractResetToken(email);
    const storedToken = await PasswordResetToken.findOne({ userId: user._id }).select("+tokenHash");
    assert.ok(storedToken);
    assert.notEqual(storedToken.tokenHash, rawToken, "Only a token hash should be stored.");
    assert.equal(storedToken.status, "pending");

    const reset = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: rawToken, newPassword: "NewPassword456!" });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));

    const updatedUser = await User.findById(user._id).select("+passwordHash");
    assert.equal(updatedUser.tokenVersion, 1);
    assert.equal(await bcrypt.compare("NewPassword456!", updatedUser.passwordHash), true);

    const oldSession = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${oldAccessToken}`);
    assert.equal(oldSession.status, 401, "Password reset must invalidate previously issued JWTs.");

    const oldPasswordLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "OldPassword123!" });
    assert.equal(oldPasswordLogin.status, 401);

    const newPasswordLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: "NewPassword456!" });
    assert.equal(newPasswordLogin.status, 200);
    assert.equal(jwt.decode(newPasswordLogin.body.data.token).ver, 1);

    const replay = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: rawToken, newPassword: "AnotherPassword789!" });
    assert.equal(replay.status, 400);
    assert.equal((await User.findById(user._id).select("+passwordHash")).passwordHash, updatedUser.passwordHash);
});

test("forgot password does not disclose unknown or unverified accounts", async () => {
    await createVerifiedUser("known.verified@example.com");
    await User.create({
        name: "Unverified User",
        email: "known.unverified@example.com",
        passwordHash: await bcrypt.hash("OldPassword123!", 4),
        emailVerified: false
    });

    const unknown = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "does.not.exist@example.com" });
    const unverified = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "known.unverified@example.com" });

    assert.equal(unknown.status, 202);
    assert.equal(unverified.status, 202);
    assert.equal(unknown.body.message, unverified.body.message);
    assert.equal(sentEmails.length, 0);
});

test("password reset links expire and cannot be used after expiry", async () => {
    const email = "reset.expired@example.com";
    const user = await createVerifiedUser(email);

    const forgot = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email });
    assert.equal(forgot.status, 202);
    const rawToken = extractResetToken(email);

    await PasswordResetToken.updateOne(
        { userId: user._id, status: "pending" },
        { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const reset = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: rawToken, newPassword: "NewPassword456!" });
    assert.equal(reset.status, 410);
    assert.equal((await PasswordResetToken.findOne({ userId: user._id })).status, "expired");
    assert.equal(await bcrypt.compare("NewPassword456!", (await User.findById(user._id).select("+passwordHash")).passwordHash), false);
});

test("resending a password reset rotates the link and observes cooldown", async () => {
    const email = "reset.rotation@example.com";
    const user = await createVerifiedUser(email);

    const first = await request(app).post("/api/v1/auth/forgot-password").send({ email });
    assert.equal(first.status, 202);
    const firstToken = extractResetToken(email);
    assert.equal(sentEmails.length, 1);

    const cooldownAttempt = await request(app).post("/api/v1/auth/forgot-password").send({ email });
    assert.equal(cooldownAttempt.status, 202);
    assert.equal(sentEmails.length, 1, "Cooldown must prevent a second email immediately.");

    await PasswordResetToken.collection.updateMany(
        { userId: user._id },
        { $set: { createdAt: new Date(Date.now() - 2 * 60 * 1000) } }
    );
    const second = await request(app).post("/api/v1/auth/forgot-password").send({ email });
    assert.equal(second.status, 202);
    assert.equal(sentEmails.length, 2);
    const secondToken = extractResetToken(email);
    assert.notEqual(firstToken, secondToken);

    const oldLink = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: firstToken, newPassword: "NewPassword456!" });
    assert.equal(oldLink.status, 400);

    const currentLink = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: secondToken, newPassword: "NewPassword456!" });
    assert.equal(currentLink.status, 200, JSON.stringify(currentLink.body));
});

test("reset endpoint rejects weak passwords and malformed requests", async () => {
    const weak = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: "a".repeat(32), newPassword: "short" });
    assert.equal(weak.status, 400);

    const malformed = await request(app)
        .post("/api/v1/auth/forgot-password")
        .send({ email: "not-an-email" });
    assert.equal(malformed.status, 400);
});
