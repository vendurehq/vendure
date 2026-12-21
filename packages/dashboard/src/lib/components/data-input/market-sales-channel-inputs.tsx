import { DashboardFormComponent } from '@/vdb/framework/form-engine/form-engine-types.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useLingui } from '@lingui/react/macro';

import { MultiRelationInput } from './relation-input.js';

const marketOptionsDocument = graphql(`
    query MarketInputOptions($options: MarketListOptions) {
        markets(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

const salesChannelOptionsDocument = graphql(`
    query SalesChannelInputOptions($options: SalesChannelListOptions) {
        salesChannels(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

/**
 * Picks Markets of the page's Store by code, such as the Markets a promotion is limited to. It is
 * the `market-form-input` component of a list of ids.
 */
export const MarketInput: DashboardFormComponent = props => {
    const { t } = useLingui();
    return (
        <MultiRelationInput
            {...props}
            value={toIdList(props.value)}
            config={{
                listQuery: marketOptionsDocument,
                idKey: 'id',
                labelKey: 'code',
                placeholder: t`Search markets...`,
                buildSearchFilter: (term: string) => ({ code: { contains: term } }),
            }}
            selectorLabel={t`Select markets`}
        />
    );
};

MarketInput.metadata = {
    isListInput: true,
};

/**
 * Picks SalesChannels of the page's Store by code, such as the SalesChannels a promotion is limited
 * to. It is the `sales-channel-form-input` component of a list of ids.
 */
export const SalesChannelInput: DashboardFormComponent = props => {
    const { t } = useLingui();
    return (
        <MultiRelationInput
            {...props}
            value={toIdList(props.value)}
            config={{
                listQuery: salesChannelOptionsDocument,
                idKey: 'id',
                labelKey: 'code',
                placeholder: t`Search sales channels...`,
                buildSearchFilter: (term: string) => ({ code: { contains: term } }),
            }}
            selectorLabel={t`Select sales channels`}
        />
    );
};

SalesChannelInput.metadata = {
    isListInput: true,
};

/** A configurable operation stores a list argument as a JSON string; the form holds an array. */
function toIdList(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.map(String);
    }
    if (typeof value === 'string' && value !== '') {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
        } catch {
            return [value];
        }
    }
    return [];
}
