import { Avatar, AvatarFallback } from '@/vdb/components/ui/avatar.js';
import { StoreColor } from '@/vdb/hooks/use-store-colors.js';
import { cn } from '@/vdb/lib/utils.js';
import { Store } from 'lucide-react';

const colorClasses: Record<StoreColor, string> = {
    neutral: 'bg-muted-foreground',
    'viz-1': 'bg-chart-1',
    'viz-2': 'bg-chart-2',
    'viz-3': 'bg-chart-3',
    'viz-4': 'bg-chart-4',
    'viz-5': 'bg-chart-5',
};

export function StoreIdentity({ color, className }: { color: StoreColor; className?: string }) {
    return (
        // The sidebar button cuts off the overflow of an avatar, so the dot is next to it, not in it
        <div className={cn('relative shrink-0', className)}>
            <Avatar shape="square">
                <AvatarFallback>
                    <Store className="size-4" aria-hidden="true" />
                </AvatarFallback>
            </Avatar>
            <span
                className={cn(
                    'absolute -bottom-1 -right-1 size-3.5 rounded-full border-2 border-background',
                    colorClasses[color],
                )}
            />
        </div>
    );
}

export function StoreColorSwatch({ color }: { color: StoreColor }) {
    return (
        <span
            className={cn(
                'inline-flex size-4 shrink-0 rounded-full border border-border/40',
                colorClasses[color],
            )}
            aria-hidden="true"
        />
    );
}
