import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { ScopeStore } from '@/vdb/providers/scope-provider.js';
import { Trans, useLingui } from '@lingui/react/macro';

/**
 * @description
 * The props of {@link PickAStorePrompt}.
 *
 * @docsCategory components
 * @docsPage PickAStorePrompt
 * @since 4.0.0
 */
export interface PickAStorePromptProps {
    /**
     * `inline` (the default) is one line with a menu of Stores, for a table cell or a field.
     * `page` lists the Stores, for a page or block which only works in a Store.
     */
    variant?: 'inline' | 'page';
    /** What the prompt says. Defaults to "Pick a Store to see prices". */
    message?: React.ReactNode;
}

/**
 * @description
 * Asks the administrator to pick a Store, where a value only exists per Store: prices, stock and
 * whether a variant can be bought, in the global scope. Picking a Store makes it the scope of the
 * page, so the page needs a {@link LocalScopeProvider} with an `onScopeChange`. Where the scope is
 * fixed, the prompt is text only. It lists the Stores which {@link useScope} has loaded, with "Load
 * more" for the next page.
 *
 * @docsCategory components
 * @docsPage PickAStorePrompt
 * @since 4.0.0
 */
export function PickAStorePrompt({ variant = 'inline', message }: Readonly<PickAStorePromptProps>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const { stores, setScope, isScopeFixed } = useScope();
    const text = message ?? <Trans>Pick a Store to see prices</Trans>;
    const labelOf = (store: ScopeStore) => storeCodeLabel(store.code);
    const pick = (store: ScopeStore) => setScope({ kind: 'STORE', storeId: store.id });
    const loadMore = stores.hasNextPage ? (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={stores.isFetchingNextPage}
            onClick={() => stores.fetchNextPage()}
        >
            <Trans>Load more</Trans>
        </Button>
    ) : null;

    if (isScopeFixed) {
        return (
            <span className="text-sm text-muted-foreground" data-testid="pick-a-store-prompt">
                {text}
            </span>
        );
    }

    if (variant === 'page') {
        return (
            <div className="flex flex-col items-start gap-3" data-testid="pick-a-store-prompt">
                <p className="text-sm text-muted-foreground">{text}</p>
                <div className="flex flex-wrap gap-2">
                    {stores.items.map(store => (
                        <Button
                            key={store.id}
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => pick(store)}
                        >
                            {labelOf(store)}
                        </Button>
                    ))}
                    {loadMore}
                </div>
            </div>
        );
    }

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        // Without the padding, the text starts 1px (the border) into the button. A table
                        // cell lines it up with its header by this inset.
                        // eslint-disable-next-line vendure/button-repaint-syntax -- an inline text link: no Button size has the line height, and its text wraps in a narrow field
                        className="h-auto p-0 [--content-inset:1px] text-muted-foreground in-data-[slot=field]:text-start in-data-[slot=field]:whitespace-normal"
                        data-testid="pick-a-store-prompt"
                    />
                }
            >
                {text}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {stores.items.map(store => (
                    <DropdownMenuItem key={store.id} onClick={() => pick(store)}>
                        {labelOf(store)}
                    </DropdownMenuItem>
                ))}
                {loadMore}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
