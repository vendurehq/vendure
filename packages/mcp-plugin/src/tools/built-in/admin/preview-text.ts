/** Entity codes for a preview or a refusal, quoted and sorted. */
export function quotedCodes(items: ReadonlyArray<{ code: string }>): string {
    return items
        .map(item => `"${item.code}"`)
        .sort((a, b) => a.localeCompare(b))
        .join(', ');
}
