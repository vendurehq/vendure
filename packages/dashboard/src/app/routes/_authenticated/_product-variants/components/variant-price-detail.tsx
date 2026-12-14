import { Money } from '@/vdb/components/data-display/money.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';

import { getTaxRate } from '../utils/tax-rate.js';

const taxRatesDocument = graphql(`
    query TaxRates($options: TaxRateListOptions) {
        taxRates(options: $options) {
            items {
                id
                value
                zone {
                    id
                }
                category {
                    id
                }
            }
        }
    }
`);

export const TAX_RATES_QUERY_KEY = ['taxRates'];

interface VariantPriceDetailProps {
    priceIncludesTax: boolean;
    price: number | undefined;
    currencyCode: string | undefined;
    taxCategoryId: string | undefined;
}

export function VariantPriceDetail({
    priceIncludesTax,
    price,
    currencyCode,
    taxCategoryId,
}: VariantPriceDetailProps) {
    const { t } = useLingui();
    const { market, store, isLoading: scopeLoading } = useScope();

    const { data: taxRatesData, isError } = useQuery({
        queryKey: TAX_RATES_QUERY_KEY,
        queryFn: () => api.query(taxRatesDocument, { options: { take: 999, skip: 0 } }),
    });

    // The rate is unknown until the tax rates and the scope have loaded. Until then the line
    // shows as a skeleton, not as 0% and the net price. If the tax rates
    // cannot load, the rate falls back to 0%, as the stock labels fall back to their plain text.
    // The tax zone is the active Market's, or the Store's default Market's.
    const taxRate = getTaxRate(
        taxRatesData?.taxRates.items ?? (isError ? [] : undefined),
        scopeLoading
            ? undefined
            : { defaultTaxZone: market?.defaultTaxZone ?? store?.defaultMarket?.defaultTaxZone },
        taxCategoryId,
    );
    const grossPrice =
        taxRate === undefined
            ? undefined
            : priceIncludesTax
              ? (price ?? 0)
              : Math.round((price ?? 0) * ((100 + taxRate) / 100));

    if (grossPrice === undefined) {
        return (
            <>
                <Skeleton
                    data-slot="gross-price-skeleton"
                    className="inline-block h-[0.8lh] w-40 align-middle"
                    aria-hidden="true"
                />
                <span className="sr-only">{t`Loading…`}</span>
            </>
        );
    }
    return (
        <Trans>
            <Money value={grossPrice} currency={currencyCode} /> including {taxRate}% tax
        </Trans>
    );
}
