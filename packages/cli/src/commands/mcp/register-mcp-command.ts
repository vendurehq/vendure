import { Command, Option } from 'commander';

import { runCliCommand } from '../../shared/cli-command-exit.js';

/**
 * Registers `vendure mcp`, the Developer MCP server. It speaks MCP over stdio, so it is the one
 * command not declared with `defineCommand`: its stdout belongs to the protocol, and it has no
 * envelope.
 */
export function registerMcpCommand(program: Command): void {
    program
        .command('mcp')
        .description('Run the Developer MCP server over stdio')
        .addOption(
            new Option(
                '--project <dir>',
                'The Vendure project directory. By default it is found by walking up from the current directory',
            ),
        )
        .addOption(
            new Option(
                '--mode <mode>',
                'discovery (default) offers search and one executor per behavior, direct lists every command',
            ).default('discovery'),
        )
        .action(async (options: { project?: string; mode?: string }) => {
            let exitCode: number;
            try {
                exitCode = await runCliCommand(async () => {
                    const { runMcpCommand } = await import('./mcp.js');
                    return runMcpCommand(options);
                });
            } catch (e) {
                process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
                exitCode = 1;
            }
            process.exit(exitCode);
        });
}
