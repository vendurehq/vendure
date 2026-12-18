import { Trans } from '@lingui/react/macro';

/**
 * Names a SalesChannel's assortment mode.
 */
export function AssortmentLabel({ assortment }: Readonly<{ assortment: string }>) {
    return assortment === 'ONLY' ? (
        <Trans>Only the listed items</Trans>
    ) : (
        <Trans>All except the listed items</Trans>
    );
}
