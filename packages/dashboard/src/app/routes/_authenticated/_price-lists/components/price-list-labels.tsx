import { commonStates, StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Fragment } from 'react';

import { taxBasis, type MarketReach } from '../../_product-variants/utils/variant-prices.js';
import type { usePriceAudiences, VariantPriceList } from '../hooks/use-variant-price-lists.js';

/** Why a list gives no price today: disabled, scheduled or expired. Nothing for a list in effect. */
export function PriceListStatus({
    list,
    appearance,
}: Readonly<{
    list: Pick<VariantPriceList, 'enabled' | 'validFrom' | 'validUntil'>;
    /** `icon` where the status sits in a dense header, as in the price editor's columns. */
    appearance?: 'icon';
}>) {
    const { formatDate } = useLocalFormat();
    if (!list.enabled) {
        return (
            <StatusBadge tone={commonStates.entries.disabled.tone} appearance={appearance}>
                <Trans>Disabled</Trans>
            </StatusBadge>
        );
    }
    if (list.validFrom && Date.parse(list.validFrom) > Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.pending.tone} icon={false} appearance={appearance}>
                <Trans>Scheduled for {formatDate(list.validFrom)}</Trans>
            </StatusBadge>
        );
    }
    if (list.validUntil && Date.parse(list.validUntil) <= Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.expired.tone} appearance={appearance}>
                <Trans>Expired</Trans>
            </StatusBadge>
        );
    }
    return null;
}

/**
 * Who the list is for: each target's type, with the customer group or sales channel by name when
 * the role can read it, and by id otherwise.
 */
export function PriceListAudience({
    list,
    audiences,
}: Readonly<{ list: Pick<VariantPriceList, 'targets'>; audiences: ReturnType<typeof usePriceAudiences> }>) {
    const { t } = useLingui();
    const labels: Record<string, string> = {
        public: t`Public`,
        customerGroup: t`Customer group`,
        customer: t`Customer`,
        salesChannel: t`Sales Channel`,
    };
    return list.targets.map(({ type, targetId }, index) => {
        const id = targetId ?? '';
        const value =
            type === 'customerGroup'
                ? (audiences.groups.get(id) ?? id)
                : type === 'salesChannel'
                  ? (audiences.channels.get(id) ?? id)
                  : id;
        return (
            <Fragment key={`${type}:${id}`}>
                {index > 0 && ', '}
                {labels[type] ?? type}
                {value && <> · {value}</>}
            </Fragment>
        );
    });
}

/** Whether the list's amounts include tax, or that each Market's setting applies. */
export function PriceListTaxBasis({ list, reach }: Readonly<{ list: VariantPriceList; reach: MarketReach }>) {
    const includesTax = taxBasis(list, reach);
    if (includesTax == null) return <Trans>Uses the Market’s tax setting</Trans>;
    return includesTax ? <Trans>Includes tax</Trans> : <Trans>Excludes tax</Trans>;
}
