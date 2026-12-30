import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { ReactNode } from 'react';

/**
 * Links to the page of a variant. A Seller also lists and sells variants which it does not own, and
 * cannot open the page of those, so they show without a link.
 */
export function VariantLink({
    variant,
    label = variant.name,
}: Readonly<{
    variant: { id: string; name: string; product?: { owner?: { sellerId?: string | null } | null } | null };
    label?: ReactNode;
}>) {
    const { scope } = useScope();
    const canOpen = scope?.kind !== 'SELLER' || variant.product?.owner?.sellerId === scope.sellerId;
    return (
        <DetailPageButton
            id={variant.id}
            label={label}
            href={`/product-variants/${variant.id}`}
            disabled={!canOpen}
        />
    );
}
