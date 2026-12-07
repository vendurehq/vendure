import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';

export interface StoreDefaultMarketProps {
    market: { id: string; code: string; currencyCode: string };
}

/**
 * The Store's default Market, whose currency, tax and language settings are edited on its own page.
 */
export function StoreDefaultMarket({ market }: Readonly<StoreDefaultMarketProps>) {
    return (
        <div className="flex flex-col gap-2 text-sm" data-testid="store-default-market">
            <p>
                <Link to="/markets/$id" params={{ id: market.id }} className="font-medium hover:underline">
                    {market.code}
                </Link>{' '}
                ({market.currencyCode})
            </p>
            <p className="text-muted-foreground">
                <Trans>Currency, tax and languages are set on the Market.</Trans>
            </p>
        </div>
    );
}
