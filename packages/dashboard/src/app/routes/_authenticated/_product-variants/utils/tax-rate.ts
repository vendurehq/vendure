interface TaxRateForVariant {
    value: number;
    enabled: boolean;
    customerGroup?: { id: string } | null;
    zone?: { id: string } | null;
    category: { id: string };
}

// A second page can contain another matching rate. Only a complete result
// with one general rate supports a local estimate for the Market's zone.
export function getTaxRate(
    rates: { items: TaxRateForVariant[]; totalItems: number } | undefined,
    zoneId: string | undefined,
    taxCategoryId: string | undefined,
) {
    if (!rates || rates.items.length !== rates.totalItems || !zoneId || !taxCategoryId) {
        return;
    }
    const matches = rates.items.filter(
        rate =>
            rate.enabled &&
            !rate.customerGroup &&
            rate.zone?.id === zoneId &&
            rate.category.id === taxCategoryId,
    );
    if (matches.length === 1 && Number.isFinite(matches[0].value)) {
        return matches[0].value;
    }
}
