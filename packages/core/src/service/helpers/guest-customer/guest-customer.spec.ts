import { describe, expect, it } from 'vitest';

import { CustomFieldConfig } from '../../../config/custom-field/custom-field-types';

import { mergeGuestCustomerDetails } from './guest-customer';

const customFieldConfig = [
    { name: 'nickname', type: 'string' },
    { name: 'hidden', type: 'string', public: false },
    { name: 'internal', type: 'string', internal: true },
    { name: 'tier', type: 'string', readonly: true },
    { name: 'taxNumber', type: 'string', secret: true },
    { name: 'favorite', type: 'relation' },
] as CustomFieldConfig[];

const names = { firstName: 'Jane', lastName: 'Doe' };

describe('mergeGuestCustomerDetails()', () => {
    const previous = {
        customerId: 1,
        emailAddress: 'jane@test.com',
        title: 'Dr',
        ...names,
        phoneNumber: '111111',
        customFields: { nickname: 'one' },
    };

    it('stores only public, writable custom fields, without relation and secret fields', () => {
        const details = mergeGuestCustomerDetails(
            undefined,
            1,
            {
                emailAddress: 'jane@test.com',
                ...names,
                customFields: {
                    nickname: 'one',
                    hidden: 'x',
                    internal: 'x',
                    tier: 'x',
                    taxNumber: 'x',
                    favoriteId: 1,
                    unknown: 'x',
                },
            },
            customFieldConfig,
        );
        expect(details.customFields).toEqual({ nickname: 'one' });
    });

    it('keeps the previous values that the input leaves out, for the same email address', () => {
        const input = { emailAddress: 'Jane@test.com', firstName: 'Janet', lastName: 'Doe' };
        expect(mergeGuestCustomerDetails(previous, 1, input, customFieldConfig)).toEqual({
            ...previous,
            firstName: 'Janet',
        });
    });

    it('clears a value with null', () => {
        // The API accepts null, which the generated input type leaves out
        const input: any = {
            emailAddress: 'jane@test.com',
            ...names,
            title: null,
            phoneNumber: null,
            customFields: { nickname: null },
        };
        expect(mergeGuestCustomerDetails(previous, 1, input, customFieldConfig)).toEqual({
            customerId: 1,
            ...input,
        });
    });

    it('keeps no previous values for another email address', () => {
        const input = { emailAddress: 'other@test.com', ...names };
        expect(mergeGuestCustomerDetails(previous, 2, input, customFieldConfig)).toEqual({
            customerId: 2,
            ...input,
            title: undefined,
            phoneNumber: undefined,
            customFields: {},
        });
    });
});
