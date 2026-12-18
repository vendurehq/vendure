import { EntityAssets } from '@/vdb/components/shared/entity-assets.js';
import { FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { getDashboardPageBlocks } from '@/vdb/framework/layout-engine/layout-extensions.js';
import { type PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { type UseFormReturn } from 'react-hook-form';

/**
 * The Product, Product Variant and Collection pages show their assets in the `main-form`
 * card. This block renders nothing and keeps `assets` as a block id: `PageLayout` reads the
 * `column` and `blockId` props of its children, and places the extension blocks that
 * target `assets` here.
 */
export function AssetsBlockAnchor(_props: Readonly<Pick<PageBlockProps, 'column' | 'blockId'>>) {
    return null;
}

/**
 * Renders the assets of the `main-form` card, unless an extension block replaces the
 * `assets` block. Uses the same checks as `PageLayout` before it renders that block.
 */
export function MainFormAssets({ children }: Readonly<{ children: React.ReactNode }>) {
    const page = usePage();
    const { hasPermissions } = usePermissions();
    const replaced = getDashboardPageBlocks(page.pageId ?? '').some(block => {
        const { blockId, order } = block.location.position;
        if (blockId !== 'assets' || order !== 'replace' || !block.component) {
            return false;
        }
        if (typeof block.shouldRender === 'function' && !block.shouldRender(page)) {
            return false;
        }
        const required = block.requiresPermission ?? [];
        return hasPermissions(Array.isArray(required) ? required : [required]);
    });
    return replaced ? null : children;
}

/**
 * The assets field of the `main-form` card. With fewer than 6 assets it takes the left column
 * of its grid, and with 6 or more the full width of the card. The grid splits from a 48rem card,
 * later than the other form grids: a half column of a narrower card cannot hold the featured asset
 * and a row of three thumbnails (352px: the 136px featured asset, an 8px gap and the 208px
 * `max-w-52` row of `EntityAssets`).
 */
export function MainFormAssetsField({
    assets,
    featuredAsset,
    form,
    className,
    updatePermissions,
}: Readonly<{
    assets?: AssetFragment[];
    featuredAsset?: AssetFragment | null;
    form: UseFormReturn<any>;
    className?: string;
    /** `false` shows the assets read-only. */
    updatePermissions?: boolean;
}>) {
    return (
        <MainFormAssets>
            <div className={`grid @3xl:grid-cols-2 gap-6 ${className ?? ''}`}>
                <FieldSet className="@3xl:has-[[data-asset-count=many]]:col-span-2">
                    <FieldLegend variant="label">
                        <Trans>Assets</Trans>
                    </FieldLegend>
                    <EntityAssets
                        assets={assets}
                        featuredAsset={featuredAsset}
                        updatePermissions={updatePermissions}
                        value={form.getValues()}
                        onChange={value => {
                            form.setValue('featuredAssetId', value.featuredAssetId ?? undefined, {
                                shouldDirty: true,
                                shouldValidate: true,
                            });
                            form.setValue('assetIds', value.assetIds ?? [], {
                                shouldDirty: true,
                                shouldValidate: true,
                            });
                        }}
                    />
                </FieldSet>
            </div>
        </MainFormAssets>
    );
}
