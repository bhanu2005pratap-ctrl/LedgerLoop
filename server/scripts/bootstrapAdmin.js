require("dotenv").config();

// Match the local Windows DNS workaround used by server/server.js. Production
// environments keep their configured resolver, including private DNS.
const dns = require("node:dns");
if (process.env.NODE_ENV !== "production" && process.platform === "win32") {
    dns.setServers(["8.8.8.8", "8.8.4.4"]);
}
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("../src/models/User");

async function main() {
    const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const password = String(process.env.ADMIN_PASSWORD || "");
    const resetExistingPassword = String(process.env.ADMIN_RESET_PASSWORD || "false").toLowerCase() === "true";

    if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required.");
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new Error("Set a valid ADMIN_EMAIL in server/.env.");
    if (password && Buffer.byteLength(password, "utf8") < 12) {
        throw new Error("ADMIN_PASSWORD must be at least 12 bytes. Use a new, unique password.");
    }
    if (password && Buffer.byteLength(password, "utf8") > 72) {
        throw new Error("ADMIN_PASSWORD must not exceed 72 UTF-8 bytes.");
    }

    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
    try {
        let user = await User.findOne({ email }).select("+passwordHash");
        if (!user) {
            if (!password) throw new Error("ADMIN_PASSWORD is required when creating the first admin account.");
            const passwordHash = await bcrypt.hash(password, 12);
            user = await User.create({
                name: String(process.env.ADMIN_NAME || "LedgerLoop Admin").trim().slice(0, 80),
                email,
                passwordHash,
                role: "admin",
                emailVerified: true,
                emailVerifiedAt: new Date()
            });
            console.log(`Created administrator account: ${user.email}`);
        } else {
            user.role = "admin";
            if (user.emailVerified !== true) {
                user.emailVerified = true;
                user.emailVerifiedAt = new Date();
            }
            if (resetExistingPassword) {
                if (!password) throw new Error("ADMIN_PASSWORD is required when ADMIN_RESET_PASSWORD=true.");
                user.passwordHash = await bcrypt.hash(password, 12);
                user.tokenVersion = Number(user.tokenVersion || 0) + 1;
            }
            await user.save();
            console.log(`Promoted existing account to administrator: ${user.email}`);
            if (!resetExistingPassword) console.log("Existing password was not changed.");
        }

        // Backfill the role for accounts created before the role field existed.
        await User.updateMany({ role: { $exists: false } }, { $set: { role: "user" } });
    } finally {
        await mongoose.disconnect();
    }
}

main().catch(async (error) => {
    console.error(`Admin bootstrap failed: ${error.message}`);
    try { await mongoose.disconnect(); } catch { /* ignore cleanup errors */ }
    process.exitCode = 1;
});
