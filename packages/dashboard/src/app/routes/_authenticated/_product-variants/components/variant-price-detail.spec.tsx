import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { TAX_RATES_QUERY_KEY, VariantPriceDetail } from './variant-price-detail.js';

const scopeState = vi.hoisted(() => ({
    market: { defaultTaxZone: { id: 'zone-1' }, currencyCode: 'USD' },
    store: undefined,
    isLoading: false,
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => scopeState,
}));

vi.mock('@/vdb/components/data-display/money.js', () => ({
    Money: ({ value }: { value: number }) => <>money:{value}</>,
}));

vi.mock('@lingui/react', () => ({
    useLingui: () => ({ _: (d: { message?: string; id: string }) => d.message ?? d.id }),
    Trans: ({
        message,
        id,
        values,
        components,
    }: {
        message?: string;
        id: string;
        values?: Record<string, unknown>;
        components?: Record<string, React.ReactElement>;
    }) => (
        <>
            {(message ?? id)
                .replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key]))
                .split(/(<\d+\/>)/)
                .map((part, i) => {
                    const index = /^<(\d+)\/>$/.exec(part)?.[1];
                    return index === undefined ? part : <span key={i}>{components?.[index]}</span>;
                })}
        </>
    ),
}));

const rates = [
    { enabled: true, value: 20, zone: { id: 'zone-1' }, category: { id: 'standard' } },
    { enabled: true, value: 5, zone: { id: 'zone-2' }, category: { id: 'standard' } },
];

function render(taxRates?: typeof rates, priceIncludesTax = false) {
    const queryClient = new QueryClient();
    if (taxRates) {
        queryClient.setQueryDefaults(TAX_RATES_QUERY_KEY, {
            initialData: { taxRates: { items: taxRates, totalItems: taxRates.length } },
        });
    }
    return renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
            <VariantPriceDetail
                priceIncludesTax={priceIncludesTax}
                price={1000}
                currencyCode="USD"
                taxCategoryId="standard"
            />
        </QueryClientProvider>,
    );
}

// OSS-1512, OSS-1611 — the gross price read "incl. 0% tax" and the net price until the tax rates loaded
describe('VariantPriceDetail', () => {
    it('shows skeletons, not 0% tax and the net price, while the tax rates load', () => {
        const markup = render();

        expect(markup).not.toContain('0% tax');
        expect(markup).not.toContain('money:');
        expect(markup).toContain('data-slot="gross-price-skeleton"');
    });

    it('shows skeletons while the scope loads', () => {
        scopeState.isLoading = true;
        const markup = render(rates);
        scopeState.isLoading = false;

        expect(markup).toContain('data-slot="gross-price-skeleton"');
    });

    it('shows the rate and the gross price once the tax rates have loaded', () => {
        const markup = render(rates);

        expect(markup).toContain('money:1200');
        expect(markup).toContain('including 20% tax');
        expect(markup).not.toContain('skeleton');
    });

    it('distinguishes a missing, disabled or ambiguous rate from an actual zero rate', () => {
        for (const data of [[], [{ ...rates[0], enabled: false }], [rates[0], rates[0]]]) {
            expect(render(data)).toContain('Tax estimate unavailable');
            expect(render(data)).not.toContain('0% tax');
        }
        expect(render([{ ...rates[0], value: 0 }])).toContain('including 0% tax');
    });

    it('shows the price as the gross price when prices include tax', () => {
        expect(render(rates, true)).toContain('money:1000');
    });
});
