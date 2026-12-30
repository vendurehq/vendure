import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import type { ReactNode } from 'react';

/** A link in a text to a Market of the Store. Plain text for someone who can't open the Market. */
export function MarketLink({
    storeId,
    marketId,
    variantId,
    canOpen,
    children,
}: Readonly<{
    storeId: string;
    marketId: string;
    variantId?: string;
    canOpen: boolean;
    children?: ReactNode;
}>) {
    return canOpen ? (
        <TextLink
            render={
                <Link to="/markets/$id" params={{ id: marketId }} search={{ variantId, store: storeId }} />
            }
        >
            {children}
        </TextLink>
    ) : (
        <strong className="font-medium">{children}</strong>
    );
}
