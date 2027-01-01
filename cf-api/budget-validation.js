// Shared budget consistency rule for REST and MCP budget writes:
// a yearly budget, when set, must cover twelve months of the monthly budget
// (yearly >= monthly * 12). Zero means "no limit set" for that period and is
// exempt, matching the web UI convention.
export function budgetPairError(monthly, yearly, label = 'budget') {
    if (typeof monthly !== 'number' || typeof yearly !== 'number') return null;
    if (monthly <= 0 || yearly <= 0) return null;
    const minimum = monthly * 12;
    if (yearly >= minimum) return null;
    return `${label} yearly budget (${yearly}) must be at least monthly budget * 12 (${monthly} * 12 = ${minimum}); set yearly to ${minimum} or more, or lower the monthly budget`;
}

export function categoryLimitPairError(limit) {
    return budgetPairError(limit?.monthly, limit?.yearly, `categoryLimits "${limit?.name}"`);
}
