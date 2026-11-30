import { EntityAssets } from '@/vdb/components/shared/entity-assets.js';
import { FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { getDashboardPageBlocks } from '@/vdb/framework/layout-engine/layout-extensions.js';
import { type PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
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
 * The Assets field of the `main-form` card: the featured asset with the thumbnails and
 * the Add asset button beside it. Writes `assetIds` and `featuredAssetId` to the form.
 */
export function MainFormAssetsField({
    assets,
    featuredAsset,
    form,
    className,
}: Readonly<{
    assets?: AssetFragment[];
    featuredAsset?: AssetFragment | null;
    form: UseFormReturn<any>;
    className?: string;
}>) {
    return (
        <MainFormAssets>
            <FieldSet className={className}>
                <FieldLegend variant="label">
                    <Trans>Assets</Trans>
                </FieldLegend>
                {/* The thumbnails and the Add asset button stay in one column beside the featured asset. */}
                <div className="max-w-xl">
                    <EntityAssets
                        assets={assets}
                        featuredAsset={featuredAsset}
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
                </div>
            </FieldSet>
        </MainFormAssets>
    );
}
