const ApiError = require("../utils/ApiError");

// Authorization is checked against the current database user loaded by requireAuth,
// not a role copied into the JWT. Demoting an account therefore takes effect immediately.
function requireAdmin(req, _res, next) {
    if (!req.user || req.user.role !== "admin") {
        return next(new ApiError(403, "Administrator access is required."));
    }
    return next();
}

module.exports = requireAdmin;
