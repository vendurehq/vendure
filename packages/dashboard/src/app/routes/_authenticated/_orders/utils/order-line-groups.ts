/**
 * The fields of an OrderLine which the kit rows need. A line of a kit has a `group`.
 */
export interface KitLineLike {
    id: string;
    quantity: number;
    group?: { id: string } | null;
    groupQuantity?: number | null;
}

/**
 * The fields of an OrderLineGroup (a kit) which the kit rows need.
 */
export interface KitGroupLike {
    id: string;
    name: string;
    sku: string;
    quantity: number;
}

/**
 * One row of an order table: a line which is not part of a kit, the header row of a kit, or a
 * line of a kit below its header.
 */
export type OrderTableRow<L extends KitLineLike, G extends KitGroupLike> =
    | { type: 'line'; line: L }
    | { type: 'kit'; group: G; lines: L[] }
    | { type: 'kit-line'; line: L; group: G };

/**
 * Sorts the lines into rows: each kit gets a header row at the position of its first line, and its
 * lines follow the header. Lines which are not part of a kit keep their position. A line whose
 * kit is not in `lineGroups` is shown as a plain line.
 */
export function getOrderTableRows<L extends KitLineLike, G extends KitGroupLike>(
    lines: L[],
    lineGroups: G[] | null | undefined,
): Array<OrderTableRow<L, G>> {
    const groupsById = new Map((lineGroups ?? []).map(group => [group.id, group]));
    const rows: Array<OrderTableRow<L, G>> = [];
    const shownGroups = new Set<string>();
    for (const line of lines) {
        const group = line.group ? groupsById.get(line.group.id) : undefined;
        if (!group) {
            rows.push({ type: 'line', line });
            continue;
        }
        if (shownGroups.has(group.id)) {
            continue;
        }
        shownGroups.add(group.id);
        const groupLines = lines.filter(l => l.group?.id === group.id);
        rows.push({ type: 'kit', group, lines: groupLines });
        rows.push(...groupLines.map(l => ({ type: 'kit-line' as const, line: l, group })));
    }
    return rows;
}

/**
 * Returns the whole kits that the lines of a kit still have room for, given the quantity which is
 * left on each line (for example, what is left to fulfill or to cancel).
 */
export function getAvailableKitUnits<L extends KitLineLike>(
    lines: L[],
    availableQuantity: (line: L) => number,
): number {
    if (!lines.length) {
        return 0;
    }
    return Math.min(...lines.map(line => Math.floor(availableQuantity(line) / (line.groupQuantity || 1))));
}

/**
 * Returns the quantity of each line of a kit for the given number of kits: the kits times the
 * units of the line in one kit.
 */
export function getKitLineQuantities<L extends KitLineLike>(
    lines: L[],
    kits: number,
): Record<string, number> {
    return Object.fromEntries(lines.map(line => [line.id, kits * (line.groupQuantity || 1)]));
}
