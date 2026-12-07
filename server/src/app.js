const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const authRoutes = require("./routes/authRoutes");
const groupRoutes = require("./routes/groupRoutes");
const invitationRoutes = require("./routes/invitationRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const budgetRoutes = require("./routes/budgetRoutes");
const directExpenseRoutes = require("./routes/directExpenseRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const peopleRoutes = require("./routes/peopleRoutes");
const adminRoutes = require("./routes/adminRoutes");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const ApiError = require("./utils/ApiError");
const mongoose = require("mongoose");
const connectDB = require("./config/db");
const { validateEnvironment } = require("./config/validateEnvironment");

validateEnvironment();
const app = express();

// Set the number of trusted reverse-proxy hops when deployed behind a proxy so
// rate limits use the client IP instead of the shared proxy address.
const trustProxyHops = String(process.env.TRUST_PROXY || "").trim();
if (trustProxyHops) {
    if (!/^\d+$/.test(trustProxyHops)) {
        throw new Error("TRUST_PROXY must be an integer number of trusted proxy hops.");
    }
    app.set("trust proxy", Number(trustProxyHops));
}

const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
    origin(origin, callback) {
        // Permit non-browser clients (curl, Postman, mobile clients without Origin).
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new ApiError(403, "Origin is not allowed by CORS."));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"]
}));
app.use(express.json({ limit: "1mb" }));

app.get("/api/v1/health", (_req, res) => {
    res.json({ success: true, message: "LedgerLoop API is running." });
});
// Serverless MongoDB connection management
let dbConnectionPromise = null;

mongoose.connection.on("disconnected", () => {
    dbConnectionPromise = null;
});

app.use(async (req, res, next) => {
    // Health check does not need a database connection
    if (
        req.path === "/api/v1/health" ||
        mongoose.connection.readyState === 1
    ) {
        return next();
    }

    try {
        if (!dbConnectionPromise) {
            dbConnectionPromise = connectDB().catch((error) => {
                dbConnectionPromise = null;
                throw error;
            });
        }

        await dbConnectionPromise;
        next();

    } catch (error) {
        next(error);
    }
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, message: "Too many authentication attempts. Try again later." }
});

app.use("/api/v1/auth", authLimiter, authRoutes);
app.use("/api/v1/admin", rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false
}), adminRoutes);
app.use("/api/v1/groups", groupRoutes);
app.use("/api/v1/invitations", invitationRoutes);
app.use("/api/v1/notifications", rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false
}), notificationRoutes);
app.use("/api/v1/analytics", analyticsRoutes);
app.use("/api/v1/budgets", budgetRoutes);
// People lookup is authenticated and rate-limited to discourage account enumeration.
app.use("/api/v1/people", rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, message: "Too many people searches. Try again later." }
}), peopleRoutes);
app.use("/api/v1/direct", rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, message: "Too many direct-ledger requests. Try again later." }
}), directExpenseRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
