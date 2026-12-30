import { describe, expect, it } from 'vitest';

import { buildCustomerSearchFilter } from './customer-search.js';

type CustomerFields = {
    firstName: string;
    lastName: string;
    emailAddress: string;
    phoneNumber: string;
    user?: { verified: boolean };
};

function matches(customer: CustomerFields, filter: ReturnType<typeof buildCustomerSearchFilter>): boolean {
    if (!('_or' in filter)) {
        return true;
    }
    return filter._or.some(searchGroup => {
        if (!('_and' in searchGroup)) {
            return false;
        }
        return searchGroup._and.every(clause =>
            clause._or.some(condition => {
                const field = Object.keys(condition)[0] as keyof CustomerFields;
                if (field === 'user') {
                    return false;
                }
                return customer[field].toLowerCase().includes(condition[field].contains.toLowerCase());
            }),
        );
    });
}

function mergeListPageFilter(
    columnFilter: { _and: Array<Record<string, unknown>> } | undefined,
    searchFilter: ReturnType<typeof buildCustomerSearchFilter>,
) {
    return { ...columnFilter, ...searchFilter };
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
            _or: [
                {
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

    it('composes with active column filters instead of replacing them', () => {
        const columnFilter = {
            _and: [{ user: { verified: { eq: true } } }],
        };
        const searchFilter = buildCustomerSearchFilter('Jane');
        const merged = mergeListPageFilter(columnFilter, searchFilter);
        expect(merged).toEqual({
            _and: [{ user: { verified: { eq: true } } }],
            _or: searchFilter._or,
        });
    });

    it('clears search contribution when the term is blank after trimming', () => {
        const columnFilter = {
            _and: [{ emailAddress: { contains: 'example.com' } }],
        };
        expect(mergeListPageFilter(columnFilter, buildCustomerSearchFilter(''))).toEqual(columnFilter);
        expect(mergeListPageFilter(columnFilter, buildCustomerSearchFilter('   '))).toEqual(columnFilter);
    });

    it('updates the search shape when the term changes without dropping column filters', () => {
        const columnFilter = {
            _and: [{ emailAddress: { contains: 'example.com' } }],
        };
        const janeFilter = mergeListPageFilter(columnFilter, buildCustomerSearchFilter('Jane'));
        const doeFilter = mergeListPageFilter(columnFilter, buildCustomerSearchFilter('Doe'));
        expect(janeFilter._and).toEqual(columnFilter._and);
        expect(doeFilter._and).toEqual(columnFilter._and);
        expect(janeFilter._or).not.toEqual(doeFilter._or);
    });
});