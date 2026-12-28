import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { Plural } from '@lingui/react/macro';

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
