function requireValue(value, name) {
    if (!String(value || "").trim()) throw new Error(`${name} is required in production.`);
}

function requireHttpsOrigin(value, name) {
    requireValue(value, name);
    const origins = String(value).split(",").map((origin) => origin.trim()).filter(Boolean);
    if (!origins.length) throw new Error(`${name} must contain at least one HTTPS origin.`);

    for (const origin of origins) {
        let parsed;
        try {
            parsed = new URL(origin);
        } catch {
            throw new Error(`${name} must contain valid HTTPS origins.`);
        }
        if (parsed.protocol !== "https:" || parsed.origin !== origin.replace(/\/$/, "") || parsed.username || parsed.password) {
            throw new Error(`${name} must contain only HTTPS origins, without paths or credentials.`);
        }
    }
}

function validateEnvironment(env = process.env) {
    if (env.NODE_ENV !== "production") return;

    requireValue(env.MONGODB_URI, "MONGODB_URI");
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
        throw new Error("JWT_SECRET must contain at least 32 characters in production.");
    }
    requireHttpsOrigin(env.CLIENT_ORIGIN, "CLIENT_ORIGIN");
    requireHttpsOrigin(env.APP_BASE_URL, "APP_BASE_URL");
    requireValue(env.SMTP_USER, "SMTP_USER");
    requireValue(env.SMTP_PASS, "SMTP_PASS");
}

module.exports = { validateEnvironment };
