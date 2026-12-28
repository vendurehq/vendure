import { CurrencySelector } from '@/vdb/components/shared/currency-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';

export interface DuplicatePriceListInCurrencyProps {
    currencies: string[];
    isPending: boolean;
    onDuplicate: (currencyCode: string) => void;
}

/**
 * "Duplicate in another currency": a currency select and a button. Contracts in several
 * currencies are one list per currency.
 */
export function DuplicatePriceListInCurrency({
    currencies,
    isPending,
    onDuplicate,
}: Readonly<DuplicatePriceListInCurrencyProps>) {
    const [currency, setCurrency] = useState('');
    const picked = currencies.includes(currency) ? currency : (currencies[0] ?? '');
    if (!currencies.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>The owner has no Markets in another currency.</Trans>
            </p>
        );
    }
    return (
        <div className="flex items-center gap-2" data-testid="duplicate-price-list">
            <CurrencySelector
                value={picked}
                onChange={setCurrency}
                multiple={false}
                availableCurrencyCodes={currencies}
            />
            <Button type="button" variant="outline" disabled={isPending} onClick={() => onDuplicate(picked)}>
                <Trans>Duplicate in another currency</Trans>
            </Button>
        </div>
    );
}
