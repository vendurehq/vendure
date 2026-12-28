import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { Plural, Trans } from '@lingui/react/macro';

/** Under a list of the first Stores: shows the others too. */
export function ShowAllStores({
    count,
    onClick,
    className,
}: Readonly<{ count: number; onClick: () => void; className?: string }>) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn('-ms-2.5 self-start', className)}
            onClick={onClick}
        >
            <Plural value={count} one="Show # Store" other="Show all # Stores" />
        </Button>
    );
}

/**
 * Under what a card says about the Stores: how many of them it knows, when the shop has more than one
 * request reads. Without it, a Store that is left out would look as if it had nothing to show.
 */
export function ShownStoresNote({
    shownStores,
    totalStores,
    className,
}: Readonly<{ shownStores: number; totalStores: number; className?: string }>) {
    if (totalStores <= shownStores) {
        return null;
    }
    return (
        <p className={cn('text-sm text-muted-foreground', className)}>
            <Trans>
                Showing {shownStores} of {totalStores} Stores.
            </Trans>
        </p>
    );
}
