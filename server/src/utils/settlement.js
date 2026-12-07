function calculateSettlementPlan(balances) {
    if (!Array.isArray(balances)) {
        throw new Error("Balances must be an array.");
    }

    const ids = balances.map((balance) => balance.memberId);
    if (new Set(ids).size !== ids.length) {
        throw new Error("Duplicate members found.");
    }

    let netTotal = 0n;
    for (const balance of balances) {
        if (!Number.isSafeInteger(balance.balancePaise)) {
            throw new Error("Invalid balance.");
        }
        netTotal += BigInt(balance.balancePaise);
    }

    if (netTotal !== 0n) {
        throw new Error("Group balances must net to zero.");
    }

    const debtors = balances
        .filter((balance) => balance.balancePaise < 0)
        .map((balance) => ({ ...balance }))
        .sort((a, b) => a.balancePaise - b.balancePaise ||
            a.memberId.localeCompare(b.memberId));

    const creditors = balances
        .filter((balance) => balance.balancePaise > 0)
        .map((balance) => ({ ...balance }))
        .sort((a, b) => b.balancePaise - a.balancePaise ||
            a.memberId.localeCompare(b.memberId));

    const settlements = [];
    let i = 0;
    let j = 0;

    while (i < debtors.length && j < creditors.length) {
        const debtor = debtors[i];
        const creditor = creditors[j];
        const amountPaise = Math.min(-debtor.balancePaise, creditor.balancePaise);

        settlements.push({
            fromMemberId: debtor.memberId,
            toMemberId: creditor.memberId,
            amountPaise
        });

        debtor.balancePaise += amountPaise;
        creditor.balancePaise -= amountPaise;

        if (debtor.balancePaise === 0) i++;
        if (creditor.balancePaise === 0) j++;
    }

    return settlements;
}

function createSettlementDeltas(fromMemberId, toMemberId, amountPaise) {
    if (!fromMemberId || !toMemberId || fromMemberId === toMemberId) {
        throw new Error("Invalid settlement members.");
    }
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
        throw new Error("Settlement amount must be positive paise.");
    }

    return [
        { memberId: fromMemberId, deltaPaise: amountPaise },
        { memberId: toMemberId, deltaPaise: -amountPaise }
    ];
}

module.exports = { calculateSettlementPlan, createSettlementDeltas };
