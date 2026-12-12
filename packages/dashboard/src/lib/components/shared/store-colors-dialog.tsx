import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { StoreColorPicker } from '@/vdb/components/shared/store-color-picker.js';
import { StoreIdentity } from '@/vdb/components/shared/store-identity.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreColors } from '@/vdb/hooks/use-store-colors.js';
import { useStoreListHeaders } from '@/vdb/hooks/use-store-list-headers.js';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';

export const STORE_COLORS_LIMIT = 1000;

type StoreOption = { id: string; code: string };
type StoreOptionPage = { items: StoreOption[]; totalItems: number };

/**
 * Loads up to {@link STORE_COLORS_LIMIT} Store options without passing an explicit `take`
 * on the first page, so the request never exceeds the server's `apiOptions.adminListQueryLimit`.
 */
export async function loadAllStoreOptions(
    fetchPage: (skip: number, take: number | undefined) => Promise<StoreOptionPage>,
): Promise<StoreOption[]> {
    const first = await fetchPage(0, undefined);
    const items = [...first.items];
    const pageSize = first.items.length;
    const wanted = Math.min(first.totalItems, STORE_COLORS_LIMIT);
    while (pageSize > 0 && items.length < wanted) {
        const page = await fetchPage(items.length, Math.min(pageSize, wanted - items.length));
        if (!page.items.length) {
            break;
        }
        items.push(...page.items);
    }
    return items.slice(0, STORE_COLORS_LIMIT);
}

function fetchStoreOptionsPage(
    headers: Record<string, string>,
    skip: number,
    take: number | undefined,
): Promise<StoreOptionPage> {
    return api
        .query(scopeStoreOptionsDocument, { options: { skip, take, sort: { id: 'ASC' } } }, headers)
        .then(result => result.stores);
}

interface StoreColorsDialogProps {
    stores?: Array<{ id: string; code: string }>;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function StoreColorsDialog({ stores: providedStores, open, onOpenChange }: StoreColorsDialogProps) {
    const { getColor, canEdit, isAvailable } = useStoreColors();
    const { stores } = useScope();
    const storeHeaders = useStoreListHeaders();
    const { data: allStoreOptions } = useQuery({
        queryKey: ['storeColorsDialogStores', storeHeaders],
        queryFn: () => loadAllStoreOptions((skip, take) => fetchStoreOptionsPage(storeHeaders, skip, take)),
        enabled: open && !providedStores && isAvailable && canEdit,
    });

    if (!isAvailable || !canEdit) {
        return null;
    }

    const items = providedStores ?? allStoreOptions ?? stores.items;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Customize Store colors</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Use a shared color marker to make Stores easier to recognize.</Trans>
                    </DialogDescription>
                </DialogHeader>
                <div className="divide-y">
                    {items.map(store => (
                        <div key={store.id} className="space-y-3 py-4 first:pt-1">
                            <div className="flex items-center gap-2 font-medium">
                                <StoreIdentity color={getColor(store.id)} />
                                <StoreCodeLabel code={store.code} />
                            </div>
                            <StoreColorPicker storeId={store.id} />
                        </div>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}
