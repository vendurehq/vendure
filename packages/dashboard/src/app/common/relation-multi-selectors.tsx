import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { DocumentNode } from 'graphql';
import { ReactNode, useMemo } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

const countryOptionsDocument = graphql(`
    query CountryOptions($options: CountryListOptions) {
        countries(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

const stockLocationOptionsDocument = graphql(`
    query StockLocationOptions($options: StockLocationListOptions) {
        stockLocations(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

export interface IdMultiSelectorProps {
    value: string[] | undefined;
    onChange: (value: string[]) => void;
    disabled?: boolean;
}

function NamedEntityMultiSelector({
    listQuery,
    placeholder,
    selectorLabel,
    value,
    onChange,
    disabled,
    headers,
}: Readonly<
    IdMultiSelectorProps & {
        listQuery: DocumentNode;
        placeholder: string;
        selectorLabel: ReactNode;
        headers?: Record<string, string>;
    }
>) {
    return (
        <RelationSelector<{ id: string; name: string }>
            config={{
                listQuery,
                idKey: 'id',
                labelKey: 'name',
                multiple: true,
                placeholder,
                buildSearchFilter: term => ({ name: { contains: term } }),
                headers,
            }}
            selectorLabel={selectorLabel}
            value={value ?? []}
            disabled={disabled}
            onChange={newValue => onChange(Array.isArray(newValue) ? newValue : [])}
        />
    );
}

/**
 * Picks countries by id, for example the countries a Market sells into.
 */
export function CountryMultiSelector(props: Readonly<IdMultiSelectorProps>) {
    const { t } = useLingui();
    return (
        <NamedEntityMultiSelector
            {...props}
            listQuery={countryOptionsDocument}
            placeholder={t`Search countries...`}
            selectorLabel={<Trans>Select countries</Trans>}
        />
    );
}

/**
 * Picks stock locations by id, for example the stock locations of a Market or a SalesChannel.
 * With a `storeId`, it lists that Store's stock locations, whatever the active scope.
 */
export function StockLocationMultiSelector({
    storeId,
    ...props
}: Readonly<IdMultiSelectorProps & { storeId?: string }>) {
    const { t } = useLingui();
    const headers = useMemo(
        () => (storeId ? { [uiConfig.api.storeHeaderKey]: storeId } : undefined),
        [storeId],
    );
    return (
        <NamedEntityMultiSelector
            {...props}
            listQuery={stockLocationOptionsDocument}
            placeholder={t`Search stock locations...`}
            selectorLabel={<Trans>Select stock locations</Trans>}
            headers={headers}
        />
    );
}
