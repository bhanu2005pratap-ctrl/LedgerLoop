const BASIS_POINTS = 10000;

function validateTotal(totalPaise) {
    if (!Number.isSafeInteger(totalPaise) || totalPaise <= 0) {
        throw new Error("Total must be a positive safe integer in paise.");
    }
}

function validateParticipants(participants) {
    if (!Array.isArray(participants) || participants.length === 0) {
        throw new Error("At least one participant is required.");
    }

    const ids = participants.map((participant) => participant.memberId);
    if (ids.some((id) => typeof id !== "string" || !id.trim())) {
        throw new Error("Every participant must have a valid memberId.");
    }
    if (new Set(ids).size !== ids.length) {
        throw new Error("Duplicate participants are not allowed.");
    }
}

function splitEqually(totalPaise, participants) {
    validateTotal(totalPaise);
    validateParticipants(participants);

    const sorted = [...participants].sort((a, b) =>
        a.memberId.localeCompare(b.memberId)
    );

    const base = Math.floor(totalPaise / sorted.length);
    let remainder = totalPaise % sorted.length;

    return sorted.map(({ memberId }) => {
        const amountPaise = base + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder--;
        return { memberId, amountPaise };
    });
}

function splitByPercentage(totalPaise, participants) {
    validateTotal(totalPaise);
    validateParticipants(participants);

    let totalBps = 0;
    for (const participant of participants) {
        if (!Number.isInteger(participant.percentageBps) ||
            participant.percentageBps < 0 ||
            participant.percentageBps > BASIS_POINTS) {
            throw new Error("Invalid percentage basis points.");
        }
        totalBps += participant.percentageBps;
    }

    if (totalBps !== BASIS_POINTS) {
        throw new Error("Percentages must add up to 10000 basis points.");
    }

    const total = BigInt(totalPaise);
    const denominator = BigInt(BASIS_POINTS);
    const allocations = participants.map((participant) => {
        const numerator = total * BigInt(participant.percentageBps);
        return {
            memberId: participant.memberId,
            amountPaise: Number(numerator / denominator),
            remainder: numerator % denominator
        };
    });

    const allocated = allocations.reduce(
        (sum, allocation) => sum + allocation.amountPaise,
        0
    );
    const remaining = totalPaise - allocated;

    allocations.sort((a, b) => {
        if (a.remainder !== b.remainder) {
            return a.remainder > b.remainder ? -1 : 1;
        }
        return a.memberId.localeCompare(b.memberId);
    });

    for (let i = 0; i < remaining; i++) {
        allocations[i].amountPaise++;
    }

    return allocations
        .map(({ memberId, amountPaise }) => ({ memberId, amountPaise }))
        .sort((a, b) => a.memberId.localeCompare(b.memberId));
}

function splitByCustomAmount(totalPaise, participants) {
    validateTotal(totalPaise);
    validateParticipants(participants);

    let sum = 0n;
    for (const participant of participants) {
        if (!Number.isSafeInteger(participant.amountPaise) ||
            participant.amountPaise < 0) {
            throw new Error("Custom amounts must be non-negative safe integers.");
        }
        sum += BigInt(participant.amountPaise);
    }

    if (sum !== BigInt(totalPaise)) {
        throw new Error("Custom amounts must equal the total expense.");
    }

    return [...participants]
        .map(({ memberId, amountPaise }) => ({ memberId, amountPaise }))
        .sort((a, b) => a.memberId.localeCompare(b.memberId));
}

// Positive means the member is owed money; negative means the member owes money.
function createExpenseDeltas(payerId, splits) {
    const deltas = new Map();
    const addDelta = (memberId, amount) => {
        deltas.set(memberId, (deltas.get(memberId) || 0) + amount);
    };

    const totalPaise = splits.reduce((sum, split) => sum + split.amountPaise, 0);
    addDelta(payerId, totalPaise);

    for (const split of splits) {
        addDelta(split.memberId, -split.amountPaise);
    }

    return [...deltas.entries()]
        .filter(([, deltaPaise]) => deltaPaise !== 0)
        .map(([memberId, deltaPaise]) => ({ memberId, deltaPaise }))
        .sort((a, b) => a.memberId.localeCompare(b.memberId));
}

module.exports = {
    splitEqually,
    splitByPercentage,
    splitByCustomAmount,
    createExpenseDeltas
};
