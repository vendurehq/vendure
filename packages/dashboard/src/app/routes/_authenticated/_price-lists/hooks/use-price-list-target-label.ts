import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { useQuery } from '@tanstack/react-query';

import { priceListSalesChannelsDocument } from '../price-lists.graphql.js';

const customerGroupNameDocument = graphql(`
    query PriceListTargetCustomerGroup($id: ID!) {
        customerGroup(id: $id) {
            id
            name
        }
    }
`);

const customerNameDocument = graphql(`
    query PriceListTargetCustomer($id: ID!) {
        customer(id: $id) {
            id
            firstName
            lastName
            emailAddress
        }
    }
`);

/**
 * The name of a built-in target's entity, for the targets input: a customer group's name, a
 * customer's name and email, a SalesChannel's code. Undefined for other types.
 */
export function usePriceListTargetLabel(type: string, targetId: string | null | undefined) {
    const { data } = useQuery({
        queryKey: ['priceListTargetLabel', type, targetId],
        enabled: !!targetId && ['customerGroup', 'customer'].includes(type),
        queryFn: async () => {
            if (type === 'customerGroup') {
                const result = await api.query(customerGroupNameDocument, { id: targetId! });
                return result.customerGroup?.name;
            }
            const result = await api.query(customerNameDocument, { id: targetId! });
            const c = result.customer;
            if (!c) {
                return undefined;
            }
            const name = getCustomerName(c);
            return name === c.emailAddress ? name : `${name} (${c.emailAddress})`;
        },
    });
    return data;
}

/** Placeholder: the first 100 SalesChannels the context reads. */
export function usePriceListSalesChannels(enabled: boolean) {
    const { data } = useQuery({
        queryKey: ['priceListSalesChannels'],
        enabled,
        queryFn: () => api.query(priceListSalesChannelsDocument, { options: { take: 100 } }),
    });
    return data?.salesChannels.items ?? [];
}
