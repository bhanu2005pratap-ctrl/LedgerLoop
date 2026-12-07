const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateEnvironment } = require("../src/config/validateEnvironment");

const validProductionEnvironment = {
    NODE_ENV: "production",
    MONGODB_URI: "mongodb+srv://database.example/ledgerloop",
    JWT_SECRET: "x".repeat(32),
    CLIENT_ORIGIN: "https://ledgerloop.example",
    APP_BASE_URL: "https://ledgerloop.example",
    SMTP_USER: "mailer",
    SMTP_PASS: "mail-secret"
};

test("production environment accepts HTTPS origins and required service settings", () => {
    assert.doesNotThrow(() => validateEnvironment(validProductionEnvironment));
});

test("production environment rejects missing secrets, email delivery, and insecure origins", () => {
    for (const override of [
        { JWT_SECRET: "too-short" },
        { SMTP_PASS: "" },
        { APP_BASE_URL: "http://ledgerloop.example" },
        { CLIENT_ORIGIN: "https://ledgerloop.example/path" }
    ]) {
        assert.throws(() => validateEnvironment({ ...validProductionEnvironment, ...override }));
    }
});

test("development environment does not require production services", () => {
    assert.doesNotThrow(() => validateEnvironment({ NODE_ENV: "development" }));
});
