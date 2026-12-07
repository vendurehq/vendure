import { Button } from '@/vdb/components/ui/button.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';

export interface DuplicatePriceListInCurrencyProps {
    currencies: string[];
    isPending: boolean;
    onDuplicate: (currencyCode: string) => void;
}

/**
 * "Duplicate in another currency": a currency select and a button. Contracts in several
 * currencies are one list per currency.
 *
 * Placeholder UI: the state comes from `useDuplicatePriceList`, so a redesign only replaces this
 * file.
 */
export function DuplicatePriceListInCurrency({
    currencies,
    isPending,
    onDuplicate,
}: Readonly<DuplicatePriceListInCurrencyProps>) {
    const { t } = useLingui();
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
            <NativeSelect
                aria-label={t`Currency of the copy`}
                value={picked}
                onChange={event => setCurrency(event.target.value)}
            >
                {currencies.map(code => (
                    <NativeSelectOption key={code} value={code}>
                        {code}
                    </NativeSelectOption>
                ))}
            </NativeSelect>
            <Button type="button" variant="outline" disabled={isPending} onClick={() => onDuplicate(picked)}>
                <Trans>Duplicate in another currency</Trans>
            </Button>
        </div>
    );
}
