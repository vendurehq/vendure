import { describe, expect, it } from 'vitest';

import { buildCustomerSearchFilter } from './customer-search.js';

type CustomerFields = {
    firstName: string;
    lastName: string;
    emailAddress: string;
    phoneNumber: string;
};

function matches(customer: CustomerFields, filter: ReturnType<typeof buildCustomerSearchFilter>): boolean {
    if (!('_and' in filter)) {
        return true;
    }
    return filter._and.every(clause =>
        clause._or.some(condition => {
            const field = Object.keys(condition)[0] as keyof CustomerFields;
            return customer[field].toLowerCase().includes(condition[field].contains.toLowerCase());
        }),
    );
}

const janeDoe: CustomerFields = {
    firstName: 'Jane',
    lastName: 'Doe',
    emailAddress: 'x1@example.com',
    phoneNumber: '555-0100',
};

describe('buildCustomerSearchFilter', () => {
    it('returns no filter for a blank search term', () => {
        expect(buildCustomerSearchFilter('')).toEqual({});
        expect(buildCustomerSearchFilter('   ')).toEqual({});
    });

    it('matches a single search term against any customer field', () => {
        const filter = buildCustomerSearchFilter('Jane');
        expect(filter).toEqual({
            _and: [
                {
                    _or: [
                        { firstName: { contains: 'Jane' } },
                        { lastName: { contains: 'Jane' } },
                        { emailAddress: { contains: 'Jane' } },
                        { phoneNumber: { contains: 'Jane' } },
                    ],
                },
            ],
        });
        expect(matches(janeDoe, filter)).toBe(true);
    });

    it('matches a first and last name search split across fields', () => {
        const filter = buildCustomerSearchFilter('Jane Doe');
        expect(matches(janeDoe, filter)).toBe(true);
        expect(matches(janeDoe, buildCustomerSearchFilter('Doe Jane'))).toBe(true);
        expect(matches(janeDoe, buildCustomerSearchFilter('Jane Smith'))).toBe(false);
    });

    it('normalizes whitespace in the search term', () => {
        expect(buildCustomerSearchFilter('  Jane   Doe  ')).toEqual(buildCustomerSearchFilter('Jane Doe'));
    });
});
