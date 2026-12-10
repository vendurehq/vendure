import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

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
                <TextLink render={<Link to="/markets/$id" params={{ id: market.id }} />}>
                    {market.code}
                </TextLink>{' '}
                ({market.currencyCode})
            </p>
            <p className="text-muted-foreground">
                <Trans>Currency, tax and languages are set on the Market.</Trans>
            </p>
        </div>
    );
}
