import { StatusBadge, type Tone } from '@/vdb/components/ui/status-badge.js';
import { Trans } from '@lingui/react/macro';

const LISTING_STATUS_TONES: Record<string, Tone> = {
    PENDING: 'warning',
    APPROVED: 'info',
    PAUSED: 'neutral',
};

export interface ListingStatusBadgeProps {
    status: string;
}

export function ListingStatusBadge({ status }: Readonly<ListingStatusBadgeProps>) {
    const tone = LISTING_STATUS_TONES[status] ?? 'neutral';
    return (
        <StatusBadge tone={tone} data-testid={`listing-status-${status.toLowerCase()}`}>
            {status === 'PENDING' ? (
                <Trans>Pending</Trans>
            ) : status === 'APPROVED' ? (
                <Trans>Approved</Trans>
            ) : status === 'PAUSED' ? (
                <Trans>Paused</Trans>
            ) : (
                status
            )}
        </StatusBadge>
    );
}
