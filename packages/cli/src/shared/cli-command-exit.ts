/**
 * Stops a command with an exit code without ending the Node.js process, so the code that ran it
 * can still clean up. `vendure console link` reads it from an `afterConsoleLink` hook, and
 * `vendure mcp` turns it into its exit code.
 */
export class CliCommandExit extends Error {
    constructor(readonly exitCode: number) {
        super(`CLI command requested exit code ${exitCode}`);
        this.name = 'CliCommandExit';
    }
}

export async function runCliCommand(action: () => Promise<void | number>): Promise<number> {
    try {
        return (await action()) ?? 0;
    } catch (error) {
        if (error instanceof CliCommandExit) {
            return error.exitCode;
        }
        throw error;
    }
}
