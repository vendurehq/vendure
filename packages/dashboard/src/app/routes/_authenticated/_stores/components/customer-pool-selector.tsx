import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { Trans, useLingui } from '@lingui/react/macro';

const customerPoolOptionsDocument = graphql(`
    query CustomerPoolOptions($options: CustomerPoolListOptions) {
        customerPools(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

export interface CustomerPoolSelectorProps {
    value: string | undefined;
    onChange: (value: string) => void;
}

/**
 * Picks the CustomerPool of a Store by code.
 */
export function CustomerPoolSelector({ value, onChange }: Readonly<CustomerPoolSelectorProps>) {
    const { t } = useLingui();
    return (
        <RelationSelector<{ id: string; code: string }>
            config={{
                listQuery: customerPoolOptionsDocument,
                idKey: 'id',
                labelKey: 'code',
                placeholder: t`Search customer pools...`,
                buildSearchFilter: term => ({ code: { contains: term } }),
            }}
            selectorLabel={<Trans>Select customer pool</Trans>}
            value={value || undefined}
            onChange={newValue => {
                if (typeof newValue === 'string') {
                    onChange(newValue);
                }
            }}
        />
    );
}
