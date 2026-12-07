const dns = require("node:dns");

require("dotenv").config();

// Keep the local Windows DNS workaround out of production, where DNS must be
// supplied by the deployment environment (including private network resolvers).
if (process.env.NODE_ENV !== "production" && process.platform === "win32") {
    dns.setServers(["8.8.8.8", "8.8.4.4"]);
}

const http = require("node:http");
const { validateEnvironment } = require("./src/config/validateEnvironment");
const app = require("./src/app");
const connectDB = require("./src/config/db");

const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
    validateEnvironment();
    if (!process.env.MONGODB_URI) {
        throw new Error("MONGODB_URI is missing. Add it to your .env file.");
    }

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
        throw new Error("JWT_SECRET must contain at least 32 characters.");
    }

    await connectDB();

    const server = http.createServer(app);
    server.listen(PORT, () => {
        console.log(`LedgerLoop API listening on http://localhost:${PORT}`);
    });

    const shutdown = (signal) => {
        console.log(`${signal} received. Shutting down...`);
        server.close(() => {
            console.log("HTTP server closed.");
            process.exit(0);
        });
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch((error) => {
    console.error("Failed to start LedgerLoop:", error.message);
    process.exit(1);
});
