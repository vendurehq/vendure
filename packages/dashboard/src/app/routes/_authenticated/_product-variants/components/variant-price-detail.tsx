import { Money } from '@/vdb/components/data-display/money.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';

import { getTaxRate } from '../utils/tax-rate.js';

const taxRatesDocument = graphql(`
    query TaxRates($options: TaxRateListOptions) {
        taxRates(options: $options) {
            totalItems
            items {
                id
                value
                enabled
                customerGroup {
                    id
                }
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
    priceIncludesTax: boolean | undefined;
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
    const { market, store, scope, isLoading: scopeLoading } = useScope();
    // The tax rates of the page's Market, such as the Market of the variant page's Store
    const scopedApi = useScopedApi();

    const activeMarket = market ?? store?.defaultMarket;
    const matchesMarket =
        !!activeMarket &&
        currencyCode === activeMarket.currencyCode &&
        (!scope?.marketCode || scope.marketCode === activeMarket.code) &&
        (!scope?.storeId || scope.storeId === store?.id);
    const {
        data: taxRatesData,
        isError,
        isPending,
    } = useQuery({
        queryKey: [...TAX_RATES_QUERY_KEY, scope, activeMarket?.id],
        enabled: !scopeLoading && matchesMarket,
        // A scope change must not reuse the previous Market's rates while loading.
        placeholderData: undefined,
        queryFn: () => scopedApi.query(taxRatesDocument, { options: { take: 999, skip: 0 } }),
    });

    if (scopeLoading || (matchesMarket && isPending)) {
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
    const taxRate = getTaxRate(taxRatesData?.taxRates, activeMarket?.defaultTaxZone?.id, taxCategoryId);
    if (isError || !matchesMarket || taxRate == null || price == null || priceIncludesTax == null) {
        return <Trans>Tax estimate unavailable</Trans>;
    }
    const grossPrice = priceIncludesTax ? price : Math.round(price * ((100 + taxRate) / 100));
    return (
        <Trans>
            Estimated <Money value={grossPrice} currency={currencyCode} /> including {taxRate}% tax
        </Trans>
    );
}
