import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { Trans } from '@lingui/react/macro';
import { useMemo } from 'react';

/**
 * Names the Store a page reads and saves in when its link sets one, also when that is the
 * Dashboard's own Store, for the action bar of a page without a Store picker. Renders nothing when
 * the link sets none: the page then works in the Dashboard's scope, which the sidebar names.
 */
export function PageStoreLabel() {
    const localScope = useLocalScope();
    // A page whose scope is refused, such as of a deleted Store, works in the Dashboard's scope
    const scope = localScope?.isCovered ? localScope.scope : undefined;
    const scopes = useMemo(() => (scope ? [scope] : []), [scope]);
    const { labelFor } = useScopeLabels(scopes);
    if (!scope) {
        return null;
    }
    const label = labelFor(scope);
    return (
        <span className="flex items-center gap-2 text-sm" data-testid="page-store-label">
            <span className="text-muted-foreground">
                <Trans>Store</Trans>
            </span>
            <Tooltip>
                <TooltipTrigger render={<span className="max-w-40 truncate" />}>{label}</TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
            </Tooltip>
        </span>
    );
}
