import { Money } from '@/vdb/components/data-display/money.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';

const taxRatesDocument = graphql(`
    query TaxRates($options: TaxRateListOptions) {
        taxRates(options: $options) {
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

    const { data: taxRatesData, isError } = useQuery({
        queryKey: [...TAX_RATES_QUERY_KEY, scope],
        placeholderData: undefined,
        queryFn: () => api.query(taxRatesDocument, { options: { take: 999, skip: 0 } }),
    });

    if (scopeLoading || (!taxRatesData && !isError)) {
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
    const activeMarket = market ?? store?.defaultMarket;
    const zoneId = activeMarket?.defaultTaxZone?.id;
    const matches = taxRatesData?.taxRates.items.filter(
        rate =>
            rate.enabled &&
            !rate.customerGroup &&
            rate.zone?.id === zoneId &&
            rate.category.id === taxCategoryId,
    );
    if (
        isError ||
        !zoneId ||
        matches?.length !== 1 ||
        price == null ||
        priceIncludesTax == null ||
        currencyCode !== activeMarket?.currencyCode
    ) {
        return <Trans>Tax estimate unavailable</Trans>;
    }
    const taxRate = matches[0].value;
    const grossPrice = priceIncludesTax ? price : Math.round(price * ((100 + taxRate) / 100));
    return (
        <Trans>
            Estimated <Money value={grossPrice} currency={currencyCode} /> including {taxRate}% tax
        </Trans>
    );
}
