const ApiError = require("./ApiError");

function parseWithSchema(schema, value) {
    const result = schema.safeParse(value);

    if (!result.success) {
        throw new ApiError(400, "Validation failed.", result.error.flatten());
    }

    return result.data;
}

module.exports = parseWithSchema;
