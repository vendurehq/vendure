import { Badge } from '@/vdb/components/ui/badge.js';
import { Trans } from '@lingui/react/macro';

type CustomerPoolRef = { id: string; code: string };

/**
 * The CustomerPool a Customer belongs to. Only shown when there are several pools, that is, when
 * Stores have separate customer bases.
 */
export function CustomerPoolBadge({ pool }: Readonly<{ pool?: CustomerPoolRef | null }>) {
    return pool ? <Badge variant="outline">{pool.code}</Badge> : null;
}

export function CustomerPoolHeader() {
    return <Trans>Customer pool</Trans>;
}

export function CustomerPoolCell({
    row,
}: Readonly<{ row: { original: { pool?: CustomerPoolRef | null } } }>) {
    return <CustomerPoolBadge pool={row.original.pool} />;
}
