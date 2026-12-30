export function buildCustomerSearchFilter(searchTerm: string) {
    const terms = searchTerm.trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0) {
        return {};
    }
    return {
        _or: [
            {
                _and: terms.map(term => ({
                    _or: [
                        { firstName: { contains: term } },
                        { lastName: { contains: term } },
                        { emailAddress: { contains: term } },
                        { phoneNumber: { contains: term } },
                    ],
                })),
            },
        ],
    };
}
