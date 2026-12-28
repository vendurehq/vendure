/** The file that was written. */
export function render(output: { file: string }): string {
    return `Generated schema: ${output.file}`;
}
