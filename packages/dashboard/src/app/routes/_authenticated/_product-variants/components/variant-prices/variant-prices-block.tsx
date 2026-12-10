import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ToggleGroup, ToggleGroupItem } from '@/vdb/components/ui/toggle-group.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useNavigate, useSearch } from '@tanstack/react-router';

import { useVariantPrices } from './use-variant-prices.js';
import { VariantPricesByMarket } from './variant-prices-by-market.js';
import { VariantPricesOverrides } from './variant-prices-overrides.js';
import { VariantPricesTable } from './variant-prices-table.js';

export const VARIANT_PRICE_LAYOUTS = ['table', 'market', 'overrides'] as const;
export type VariantPriceLayout = (typeof VARIANT_PRICE_LAYOUTS)[number];

/** The price layout picked with `?prices=` on the variant page, or undefined for today's page. */
export function useVariantPriceLayout(): VariantPriceLayout | undefined {
    const search = useSearch({ strict: false }) as { prices?: string };
    return VARIANT_PRICE_LAYOUTS.find(layout => layout === search.prices);
}

/** Every price of the variant, editable in place, in the layout `?prices=` names. */
export function VariantPricesBlock({
    productVariantId,
    layout,
}: Readonly<{ productVariantId: string; layout: VariantPriceLayout }>) {
    const { t } = useLingui();
    const navigate = useNavigate();
    const prices = useVariantPrices(productVariantId);
    const setLayout = (next: string) =>
        navigate({
            to: '.',
            search: (previous: Record<string, unknown>) => ({ ...previous, prices: next }),
            replace: true,
        } as never);
    return (
        <div className="grid gap-4">
            <ToggleGroup
                variant="outline"
                size="sm"
                value={[layout]}
                onValueChange={values => values[0] && setLayout(values[0])}
                aria-label={t`Price layout`}
                className="justify-self-start"
            >
                <ToggleGroupItem value="table">
                    <Trans>A · One table</Trans>
                </ToggleGroupItem>
                <ToggleGroupItem value="market">
                    <Trans>B · By Market</Trans>
                </ToggleGroupItem>
                <ToggleGroupItem value="overrides">
                    <Trans>C · Base and overrides</Trans>
                </ToggleGroupItem>
            </ToggleGroup>
            {prices.isLoading ? (
                <div className="grid gap-2">
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-full" />
                </div>
            ) : prices.error ? (
                <p className="text-sm text-destructive-text">{prices.error.message}</p>
            ) : layout === 'table' ? (
                <VariantPricesTable prices={prices} />
            ) : layout === 'market' ? (
                <VariantPricesByMarket prices={prices} />
            ) : (
                <VariantPricesOverrides prices={prices} />
            )}
        </div>
    );
}
