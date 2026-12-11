import { ChannelCodeLabel } from '@/vdb/components/shared/channel-code-label.js';
import { ChannelColorPicker } from '@/vdb/components/shared/channel-color-picker.js';
import { ChannelIdentity } from '@/vdb/components/shared/channel-identity.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { scopeStoreOptionsDocument } from '@/vdb/graphql/scope.graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useChannelColors } from '@/vdb/hooks/use-channel-colors.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { getScopeCoverage, getStoreListHeaders } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { uiConfig } from 'virtual:vendure-ui-config';

export const CHANNEL_COLORS_STORE_LIMIT = 1000;

type StoreOption = { id: string; code: string };
type StoreOptionPage = { items: StoreOption[]; totalItems: number };

/**
 * Loads up to {@link CHANNEL_COLORS_STORE_LIMIT} Store options without passing an explicit `take`
 * on the first page, so the request never exceeds the server's `apiOptions.adminListQueryLimit`.
 */
export async function loadAllStoreOptions(
    fetchPage: (skip: number, take: number | undefined) => Promise<StoreOptionPage>,
): Promise<StoreOption[]> {
    const first = await fetchPage(0, undefined);
    const items = [...first.items];
    const pageSize = first.items.length;
    const wanted = Math.min(first.totalItems, CHANNEL_COLORS_STORE_LIMIT);
    while (pageSize > 0 && items.length < wanted) {
        const page = await fetchPage(items.length, Math.min(pageSize, wanted - items.length));
        if (!page.items.length) {
            break;
        }
        items.push(...page.items);
    }
    return items.slice(0, CHANNEL_COLORS_STORE_LIMIT);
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

interface ChannelColorsDialogProps {
    channels?: Array<{ id: string; code: string }>;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function ChannelColorsDialog({ channels, open, onOpenChange }: ChannelColorsDialogProps) {
    const { getColor, canEdit, isAvailable } = useChannelColors();
    const { stores } = useScope();
    const { scopes } = useAuth();
    const storeHeaders =
        getStoreListHeaders(getScopeCoverage(scopes), uiConfig.api.storeHeaderKey) ?? WITHOUT_SCOPE_HEADERS;
    const { data: allStoreOptions } = useQuery({
        queryKey: ['channelColorsDialogStores', storeHeaders],
        queryFn: () => loadAllStoreOptions((skip, take) => fetchStoreOptionsPage(storeHeaders, skip, take)),
        enabled: open && !channels && isAvailable && canEdit,
    });

    if (!isAvailable || !canEdit) {
        return null;
    }

    const items = channels ?? allStoreOptions ?? stores.items;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Customize channel colors</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Use a shared color marker to make channels easier to recognize.</Trans>
                    </DialogDescription>
                </DialogHeader>
                <div className="divide-y">
                    {items.map(channel => (
                        <div key={channel.id} className="space-y-3 py-4 first:pt-1">
                            <div className="flex items-center gap-2 font-medium">
                                <ChannelIdentity color={getColor(channel.id)} />
                                <ChannelCodeLabel code={channel.code} />
                            </div>
                            <ChannelColorPicker channelId={channel.id} />
                        </div>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}
