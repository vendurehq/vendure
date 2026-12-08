import { Money } from '@/vdb/components/data-display/money.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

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
    const { market, store } = useScope();
    const [taxRate, setTaxRate] = useState(0);
    const [grossPrice, setGrossPrice] = useState(0);

    // Fetch tax rates
    const { data: taxRatesData } = useQuery({
        queryKey: ['taxRates'],
        queryFn: () => api.query(taxRatesDocument, { options: { take: 999, skip: 0 } }),
    });

    const defaultTaxZone = market?.defaultTaxZone?.id ?? store?.defaultMarket?.defaultTaxZone?.id;

    useEffect(() => {
        if (!taxRatesData?.taxRates.items) {
            return;
        }

        if (!defaultTaxZone) {
            setTaxRate(0);
            return;
        }

        const applicableRate = taxRatesData.taxRates.items.find(
            taxRate => taxRate.zone?.id === defaultTaxZone && taxRate.category.id === taxCategoryId,
        );

        if (!applicableRate) {
            setTaxRate(0);
            return;
        }

        setTaxRate(applicableRate.value);
    }, [taxRatesData, defaultTaxZone, taxCategoryId]);

    useEffect(() => {
        if (priceIncludesTax) {
            setGrossPrice(price ?? 0);
        } else {
            setGrossPrice(Math.round((price ?? 0) * ((100 + taxRate) / 100)));
        }
    }, [price, taxRate, priceIncludesTax]);

    return (
        <Field>
            <FieldLabel>
                <Trans>Gross price</Trans>{' '}
                <span className="text-muted-foreground">
                    <Trans>(incl. {taxRate}% tax)</Trans>
                </span>
            </FieldLabel>
            <div className="text-sm pt-1.5">
                <Money value={grossPrice} currency={currencyCode} />
            </div>
        </Field>
    );
}
