import { getDashboardPageBlocks } from '@/vdb/framework/layout-engine/layout-extensions.js';
import { type PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import React from 'react';

/**
 * The Product and Product Variant pages show their assets in the `main-form` card.
 * This block renders nothing and keeps `assets` as a block id: `PageLayout` reads the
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
