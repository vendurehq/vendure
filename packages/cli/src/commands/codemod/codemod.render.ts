/** The codemod reported its changes while it ran. */
export function render(output: { transform: string; path: string }): string {
    return `Codemod "${output.transform}" done in ${output.path}`;
}
