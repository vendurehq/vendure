import { describe, expect, it } from 'vitest';

import { getCustomerName } from './customer-name.js';

const emailAddress = 'ada@example.com';

describe('getCustomerName()', () => {
    it.each([
        ['both names', { firstName: 'Ada', lastName: 'Lovelace', emailAddress }, 'Ada Lovelace'],
        ['a first name only', { firstName: 'Ada', lastName: '', emailAddress }, 'Ada'],
        ['a last name only', { firstName: null, lastName: 'Lovelace', emailAddress }, 'Lovelace'],
        ['empty names', { firstName: '', lastName: '', emailAddress }, emailAddress],
        ['blank names', { firstName: ' ', lastName: ' ', emailAddress }, emailAddress],
        ['null names', { firstName: null, lastName: null, emailAddress }, emailAddress],
        ['no names and no email address', { firstName: null, lastName: null }, ''],
        ['no customer', null, ''],
    ])('names a customer with %s', (_, customer, expected) => {
        expect(getCustomerName(customer)).toBe(expected);
    });
});
