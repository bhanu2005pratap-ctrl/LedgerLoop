const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const User = require("../src/models/User");
const {
    buildExpenseListQuery,
    buildExpenseDescriptionSuggestionPipeline
} = require("../src/utils/expenseListQuery");

const baseFilter = { groupId: new mongoose.Types.ObjectId() };
const memberIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];

function withUserFind(result, callback) {
    const originalFind = User.find;
    let criteria;
    User.find = (query) => {
        criteria = query;
        return {
            select() {
                return { lean: async () => result };
            }
        };
    };
    return Promise.resolve(callback(() => criteria)).finally(() => {
        User.find = originalFind;
    });
}

test("expense list query builds ledger-scoped filters and stable pagination", async () => {
    const result = await buildExpenseListQuery({
        page: "2",
        limit: "25",
        category: "grocery",
        status: "active",
        minAmountPaise: "5000",
        maxAmountPaise: "25000",
        sort: "highest",
        paidBy: String(memberIds[0]),
        participant: String(memberIds[1])
    }, baseFilter, memberIds);

    assert.equal(result.page, 2);
    assert.equal(result.limit, 25);
    assert.deepEqual(result.sort, { totalPaise: -1, createdAt: -1, _id: -1 });
    assert.deepEqual(result.filter.$and[0], baseFilter);
    assert.ok(result.filter.$and.some((item) => item.category === "grocery"));
    assert.ok(result.filter.$and.some((item) => item.totalPaise?.$gte === 5000 && item.totalPaise?.$lte === 25000));
    assert.ok(result.filter.$and.some((item) => item.$or?.some((clause) => clause.status === "active")));
});

test("date filters use inclusive IST calendar days with an exclusive end boundary", async () => {
    const result = await buildExpenseListQuery({ dateFrom: "2026-12-01", dateTo: "2026-12-06" }, baseFilter, memberIds);
    const dateClause = result.filter.$and.find((item) => item.createdAt)?.createdAt;
    assert.equal(dateClause.$gte.toISOString(), "2026-11-30T18:30:00.000Z");
    assert.equal(dateClause.$lt.toISOString(), "2026-12-06T18:30:00.000Z");
});

test("text search includes only names from the current ledger and escapes regex syntax", async () => {
    await withUserFind([{ _id: memberIds[0] }], async (getCriteria) => {
        const result = await buildExpenseListQuery({ q: "Aarav (Trip)" }, baseFilter, memberIds);
        const criteria = getCriteria();
        assert.deepEqual(criteria._id.$in, memberIds.map(String));
        assert.equal(criteria.name.$regex, "Aarav \\(Trip\\)");
        const search = result.filter.$and.find((item) => item.$or);
        assert.equal(search.$or.length, 3);
        assert.equal(search.$or[0].description.$regex, "Aarav \\(Trip\\)");
    });
});

test("invalid dates, member IDs, sort values and amount ranges are rejected", async () => {
    await assert.rejects(
        buildExpenseListQuery({ dateFrom: "2026-02-30" }, baseFilter, memberIds),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        buildExpenseListQuery({ paidBy: new mongoose.Types.ObjectId().toString() }, baseFilter, memberIds),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        buildExpenseListQuery({ minAmountPaise: "500", maxAmountPaise: "100" }, baseFilter, memberIds),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        buildExpenseListQuery({ sort: "unknown" }, baseFilter, memberIds),
        (error) => error.statusCode === 400
    );
});

test("expense description suggestions use a case-insensitive prefix and stay ledger-scoped", () => {
    const pipeline = buildExpenseDescriptionSuggestionPipeline("d", baseFilter);
    assert.deepEqual(pipeline[0].$match.$and[0], baseFilter);
    assert.equal(pipeline[0].$match.$and[1].description.$regex, "^d");
    assert.equal(pipeline[0].$match.$and[1].description.$options, "i");
    assert.deepEqual(pipeline[2], { $sort: { description: 1 } });
    assert.deepEqual(pipeline[3], { $limit: 12 });
    assert.deepEqual(pipeline[4], { $project: { _id: 0, description: 1 } });
});

test("expense description suggestion prefixes escape regular-expression characters", () => {
    const pipeline = buildExpenseDescriptionSuggestionPipeline("D+", baseFilter, 50);
    assert.equal(pipeline[0].$match.$and[1].description.$regex, "^D\\+");
    assert.deepEqual(pipeline[3], { $limit: 20 });
    assert.deepEqual(buildExpenseDescriptionSuggestionPipeline("", baseFilter), []);
    assert.throws(
        () => buildExpenseDescriptionSuggestionPipeline("D".repeat(81), baseFilter),
        (error) => error.statusCode === 400
    );
});
