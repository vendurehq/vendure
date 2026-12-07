/**
 * Collects the failed checks of one contract case, so that a case reports every failure, not only
 * the first. It has no dependency on a test runner.
 */
export class ContractChecks {
    readonly failures: string[] = [];

    equal(label: string, actual: unknown, expected: unknown): void {
        const a = stableStringify(actual);
        const e = stableStringify(expected);
        if (a !== e) {
            this.failures.push(`${label}: expected ${e}, got ${a}`);
        }
    }

    /** Compares two lists as multisets: the order doesn't matter, duplicates do */
    sameMembers(label: string, actual: readonly unknown[], expected: readonly unknown[]): void {
        const sorted = (list: readonly unknown[]) =>
            [...list].sort((x, y) => stableStringify(x).localeCompare(stableStringify(y)));
        this.equal(label, sorted(actual), sorted(expected));
    }

    isTrue(label: string, condition: boolean, detail?: unknown): void {
        if (!condition) {
            this.failures.push(detail === undefined ? label : `${label}: ${stableStringify(detail)}`);
        }
    }
}

function stableStringify(value: unknown): string {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)),
              )
            : v,
    );
}
