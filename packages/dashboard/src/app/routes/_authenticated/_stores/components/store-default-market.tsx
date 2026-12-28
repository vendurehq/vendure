import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

import { ReturnToVariant } from '../../../../common/market-setup/store-market-setup.js';
import { isStoreInScope } from '../../../../common/store-settings-page/settings-page-store.js';

export interface StoreDefaultMarketProps {
    market: { id: string; code: string; currencyCode: string };
    storeId: string;
    variantId?: string;
}

/**
 * The Store's default Market, whose currency, tax and language settings are edited on its own page.
 */
export function StoreDefaultMarket({ market, storeId, variantId }: Readonly<StoreDefaultMarketProps>) {
    const { scope } = useScope();
    const { hasPermissions } = usePermissions();
    const canOpen = isStoreInScope(scope, storeId) && hasPermissions(['ReadSettings', 'ReadMarket']);
    return (
        <div className="flex flex-col gap-2 text-sm" data-testid="store-default-market">
            <p>
                {canOpen ? (
                    <TextLink
                        render={
                            <Link
                                to="/markets/$id"
                                params={{ id: market.id }}
                                search={{ variantId, store: storeId }}
                            />
                        }
                    >
                        {market.code}
                    </TextLink>
                ) : (
                    market.code
                )}{' '}
                ({market.currencyCode})
            </p>
            <p className="text-muted-foreground">
                <Trans>A Sales Channel can have a different default Market.</Trans>
            </p>
            <ReturnToVariant variantId={variantId} />
        </div>
    );
}
