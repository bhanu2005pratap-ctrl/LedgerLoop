const test = require("node:test");
const assert = require("node:assert/strict");

const {
    splitEqually,
    splitByPercentage,
    splitByCustomAmount,
    createExpenseDeltas
} = require("../src/utils/splitExpense");
const {
    calculateSettlementPlan,
    createSettlementDeltas
} = require("../src/utils/settlement");

test("equal split distributes remainder paise deterministically", () => {
    const result = splitEqually(10000, [
        { memberId: "C" },
        { memberId: "A" },
        { memberId: "B" }
    ]);

    assert.deepEqual(result, [
        { memberId: "A", amountPaise: 3334 },
        { memberId: "B", amountPaise: 3333 },
        { memberId: "C", amountPaise: 3333 }
    ]);
});

test("percentage split sums exactly to the expense total", () => {
    const result = splitByPercentage(10001, [
        { memberId: "A", percentageBps: 5000 },
        { memberId: "B", percentageBps: 3000 },
        { memberId: "C", percentageBps: 2000 }
    ]);

    assert.equal(result.reduce((sum, item) => sum + item.amountPaise, 0), 10001);
});

test("percentage split rejects percentages that do not total 100%", () => {
    assert.throws(() => splitByPercentage(10000, [
        { memberId: "A", percentageBps: 5000 },
        { memberId: "B", percentageBps: 4000 }
    ]));
});

test("custom split rejects incorrect totals", () => {
    assert.throws(() => splitByCustomAmount(10000, [
        { memberId: "A", amountPaise: 5000 },
        { memberId: "B", amountPaise: 4000 }
    ]));
});

test("expense deltas net to zero and account for the payer's share", () => {
    const result = createExpenseDeltas("A", [
        { memberId: "A", amountPaise: 3000 },
        { memberId: "B", amountPaise: 7000 }
    ]);

    assert.deepEqual(result, [
        { memberId: "A", deltaPaise: 7000 },
        { memberId: "B", deltaPaise: -7000 }
    ]);
});

test("settlement plan clears all balances", () => {
    const result = calculateSettlementPlan([
        { memberId: "A", balancePaise: -7000 },
        { memberId: "B", balancePaise: 2000 },
        { memberId: "C", balancePaise: 5000 }
    ]);

    assert.deepEqual(result, [
        { fromMemberId: "A", toMemberId: "C", amountPaise: 5000 },
        { fromMemberId: "A", toMemberId: "B", amountPaise: 2000 }
    ]);
});

test("settlement deltas balance to zero", () => {
    const result = createSettlementDeltas("A", "B", 5000);
    assert.equal(result.reduce((sum, item) => sum + item.deltaPaise, 0), 0);
});

test("invalid totals, duplicate members and unbalanced group balances are rejected", () => {
    assert.throws(() => splitEqually(0, [{ memberId: "A" }]));
    assert.throws(() => splitEqually(100, [
        { memberId: "A" }, { memberId: "A" }
    ]));
    assert.throws(() => calculateSettlementPlan([
        { memberId: "A", balancePaise: -100 },
        { memberId: "B", balancePaise: 50 }
    ]));
});

test("equal split handles more participants than paise", () => {
    const result = splitEqually(2, [
        { memberId: "D" },
        { memberId: "B" },
        { memberId: "A" },
        { memberId: "C" }
    ]);

    assert.deepEqual(result, [
        { memberId: "A", amountPaise: 1 },
        { memberId: "B", amountPaise: 1 },
        { memberId: "C", amountPaise: 0 },
        { memberId: "D", amountPaise: 0 }
    ]);
});

test("percentage split distributes remainder deterministically", () => {
    const result = splitByPercentage(1, [
        { memberId: "C", percentageBps: 3333 },
        { memberId: "A", percentageBps: 3334 },
        { memberId: "B", percentageBps: 3333 }
    ]);

    assert.deepEqual(result, [
        { memberId: "A", amountPaise: 1 },
        { memberId: "B", amountPaise: 0 },
        { memberId: "C", amountPaise: 0 }
    ]);
});

test("valid custom split preserves exact amounts", () => {
    const result = splitByCustomAmount(10001, [
        { memberId: "A", amountPaise: 3334 },
        { memberId: "B", amountPaise: 6667 }
    ]);

    assert.equal(
        result.reduce((sum, item) => sum + item.amountPaise, 0),
        10001
    );
});

test("expense balances work when payer is not a participant", () => {
    const result = createExpenseDeltas("P", [
        { memberId: "A", amountPaise: 4000 },
        { memberId: "B", amountPaise: 6000 }
    ]);

    assert.deepEqual(result, [
        { memberId: "A", deltaPaise: -4000 },
        { memberId: "B", deltaPaise: -6000 },
        { memberId: "P", deltaPaise: 10000 }
    ]);

    const net = result.reduce(
        (sum, item) => sum + BigInt(item.deltaPaise),
        0n
    );

    assert.equal(net, 0n);
});

test("settlement plan supports multiple debtors and creditors", () => {
    const result = calculateSettlementPlan([
        { memberId: "A", balancePaise: -7000 },
        { memberId: "B", balancePaise: -2000 },
        { memberId: "C", balancePaise: 5000 },
        { memberId: "D", balancePaise: 4000 }
    ]);

    assert.deepEqual(result, [
        { fromMemberId: "A", toMemberId: "C", amountPaise: 5000 },
        { fromMemberId: "A", toMemberId: "D", amountPaise: 2000 },
        { fromMemberId: "B", toMemberId: "D", amountPaise: 2000 }
    ]);
});