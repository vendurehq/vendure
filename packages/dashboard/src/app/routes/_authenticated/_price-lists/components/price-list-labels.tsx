import { commonStates, StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';

import { taxBasis, type MarketReach } from '../../_product-variants/utils/variant-prices.js';
import type { VariantPriceList } from '../hooks/use-variant-price-lists.js';

/** Why a list gives no price today: disabled, scheduled or expired. Nothing for a list in effect. */
export function PriceListStatus({
    list,
}: Readonly<{ list: Pick<VariantPriceList, 'enabled' | 'validFrom' | 'validUntil'> }>) {
    const { formatDate } = useLocalFormat();
    if (!list.enabled) {
        return (
            <StatusBadge tone={commonStates.entries.disabled.tone}>
                <Trans>Disabled</Trans>
            </StatusBadge>
        );
    }
    if (list.validFrom && Date.parse(list.validFrom) > Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.pending.tone} icon={false}>
                <Trans>Scheduled for {formatDate(list.validFrom)}</Trans>
            </StatusBadge>
        );
    }
    if (list.validUntil && Date.parse(list.validUntil) <= Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.expired.tone}>
                <Trans>Expired</Trans>
            </StatusBadge>
        );
    }
    return null;
}

/** Whether the list's amounts include tax, or that each Market's setting applies. */
export function PriceListTaxBasis({ list, reach }: Readonly<{ list: VariantPriceList; reach: MarketReach }>) {
    const includesTax = taxBasis(list, reach);
    if (includesTax == null) return <Trans>Uses the Market’s tax setting</Trans>;
    return includesTax ? <Trans>Includes tax</Trans> : <Trans>Excludes tax</Trans>;
}
