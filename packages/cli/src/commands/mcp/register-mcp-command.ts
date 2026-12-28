import { Command, Option } from 'commander';

import { explainProjectFlag, PROJECT_DIR_FLAG } from '../../command-host/command-flags.js';
import { runCliCommand } from '../../shared/cli-command-exit.js';

/**
 * Registers `vendure mcp`, the Developer MCP server. It speaks MCP over stdio, so it is the one
 * command not declared with `defineCommand`: its stdout belongs to the protocol, and it has no
 * envelope.
 */
export function registerMcpCommand(program: Command): void {
    const command = program.command('mcp');
    command
        .configureOutput({ outputError: (text, write) => write(explainProjectFlag(command, text)) })
        .description('Run the Developer MCP server over stdio')
        .addOption(
            new Option(
                `${PROJECT_DIR_FLAG} <dir>`,
                'The Vendure project directory. By default it is found by walking up from the current directory',
            ),
        )
        .addOption(
            new Option(
                '--mode <mode>',
                'discovery (default) offers search and one executor per behavior, direct lists every command',
            ).default('discovery'),
        )
        .action(async (options: { dir?: string; mode?: string }) => {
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
