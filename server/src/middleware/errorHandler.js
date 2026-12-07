const mongoose = require("mongoose");
const ApiError = require("../utils/ApiError");

function notFound(req, _res, next) {
    next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`));
}

function errorHandler(error, _req, res, _next) {
    let statusCode = error.statusCode || 500;
    let message = error.message || "Internal server error.";
    let details = error.details || undefined;

    if (error.type === "entity.parse.failed") {
        statusCode = 400;
        message = "Request body contains invalid JSON.";
    } else if (error.type === "entity.too.large") {
        statusCode = 413;
        message = "Request body is too large.";
    } else if (error instanceof mongoose.Error.ValidationError) {
        statusCode = 400;
        message = "Database validation failed.";
        details = Object.fromEntries(
            Object.entries(error.errors).map(([key, value]) => [key, value.message])
        );
    } else if (error instanceof mongoose.Error.CastError) {
        statusCode = 400;
        message = "Invalid identifier or value format.";
    } else if (error.code === 11000) {
        statusCode = 409;
        message = "A record with this unique value already exists.";
    }

    if (statusCode >= 500) {
        console.error(error);
        message = process.env.NODE_ENV === "production"
            ? "Internal server error."
            : message;
    }

    res.status(statusCode).json({
        success: false,
        message,
        ...(details ? { details } : {}),
        ...(process.env.NODE_ENV === "development" && statusCode >= 500
            ? { stack: error.stack }
            : {})
    });
}

module.exports = { notFound, errorHandler };
