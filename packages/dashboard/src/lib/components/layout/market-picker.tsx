import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useMarketPicker } from '@/vdb/hooks/use-market-picker.js';
import { useLingui } from '@lingui/react/macro';

/**
 * @description
 * Picks a Market of the page's Store. Renders nothing unless the page has a scope of its own (see
 * {@link LocalScopeProvider}) and its Store has more than one Market. The data and actions come from
 * {@link useMarketPicker}.
 *
 * @docsCategory components
 * @docsPage MarketPicker
 * @since 4.0.0
 */
export function MarketPicker() {
    const { t } = useLingui();
    const { markets, activeMarketCode, setMarket, isVisible } = useMarketPicker();
    if (!isVisible) {
        return null;
    }
    const items = Object.fromEntries(markets.map(m => [m.code, `${m.code} (${m.currencyCode})`]));
    return (
        <Select
            items={items}
            value={activeMarketCode ?? null}
            onValueChange={value => {
                if (value != null) {
                    setMarket(value);
                }
            }}
        >
            <SelectTrigger className="w-full h-8" aria-label={t`Market`} data-testid="market-picker">
                <SelectValue placeholder={t`Market`} />
            </SelectTrigger>
            <SelectContent>
                {markets.map(m => (
                    <SelectItem key={m.code} value={m.code}>
                        {items[m.code]}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
