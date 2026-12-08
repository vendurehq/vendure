import { Button } from '@/vdb/components/ui/button.js';
import type { ListingStatusAction } from '@/vdb/hooks/use-set-listing-status.js';
import { Trans } from '@lingui/react/macro';

export interface ListingStatusActionsProps {
    listingId: string;
    actions: ListingStatusAction[];
    isPending: boolean;
    onApprove: (id: string) => void;
    onPause: (id: string) => void;
    onResume: (id: string) => void;
}

export function ListingStatusActions({
    listingId,
    actions,
    isPending,
    onApprove,
    onPause,
    onResume,
}: Readonly<ListingStatusActionsProps>) {
    if (!actions.length) {
        return null;
    }

    return (
        <div className="flex items-center gap-2">
            {actions.includes('approve') ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() => onApprove(listingId)}
                >
                    <Trans>Approve</Trans>
                </Button>
            ) : null}
            {actions.includes('pause') ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() => onPause(listingId)}
                >
                    <Trans>Pause</Trans>
                </Button>
            ) : null}
            {actions.includes('resume') ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() => onResume(listingId)}
                >
                    <Trans>Resume</Trans>
                </Button>
            ) : null}
        </div>
    );
}
