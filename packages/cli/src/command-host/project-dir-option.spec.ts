import type { ManifestCommand } from '@vendure/common/lib/command/manifest';
import { Command } from 'commander';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerMcpCommand } from '../commands/mcp/register-mcp-command.js';

import { commandOptions, explainProjectFlag, misplacedProjectInput } from './command-flags.js';
import { loadCoreManifest } from './manifest.js';

/** The commands whose `--project` names a Console Project, by its id or slug. */
const CONSOLE_PROJECT_COMMANDS = ['console link'];

/**
 * The one other option with "project" in its name: `--console-project`, the spelling of 3.x, is a
 * hidden alias of `--project` on `console link`, because Vendure Console prints it.
 */
const PROJECT_ALIASES = ['console link --console-project'];

const WHY =
    '--project is reserved for a Vendure Cloud or Console project, and @vendure/cloud uses it for that. ' +
    'The directory of the Vendure project is always --dir, on every command of the CLI. ' +
    'See PROJECT_DIR_FLAG in src/command-host/command-flags.ts. ';

/** A description that says the option names the directory of the Vendure project. */
const PROJECT_DIRECTORY = /^The (?:directory of the Vendure project|Vendure project directory)\b/;

describe('the option for the project directory, over every command of the CLI', () => {
    let coreCommands: ManifestCommand[];
    let commands: Array<{ name: string; options: Map<string, string>; projectInput: boolean }>;

    beforeAll(async () => {
        coreCommands = (await loadCoreManifest()).commands;
        const program = new Command();
        registerMcpCommand(program);
        commands = [
            ...coreCommands.map(command => ({
                name: command.path.join(' '),
                options: new Map(
                    Object.entries(command.input.properties ?? {}).map(([field, schema]) => [
                        field,
                        String((schema as { description?: string }).description ?? ''),
                    ]),
                ),
                projectInput: command.requires.projectInput === true,
            })),
            // The commands that are not in the manifest, which is `mcp`.
            ...program.commands.map(command => ({
                name: command.name(),
                options: new Map(command.options.map(option => [option.attributeName(), option.description])),
                projectInput: true,
            })),
        ];
    });

    it('declares --project only where it names a Console Project', () => {
        const withProject = commands.filter(command => command.options.has('project'));

        expect(
            withProject.map(command => command.name),
            WHY,
        ).toEqual(CONSOLE_PROJECT_COMMANDS);
        for (const { name, options } of withProject) {
            expect(options.get('project'), `--project of vendure ${name}. ${WHY}`).toMatch(
                /^The Console Project\b/,
            );
        }
    });

    it('has one hidden alias of --project, on console link, and no other option for a project', () => {
        const spellings = coreCommands.flatMap(command =>
            commandOptions(command)
                .filter(option => /project/.test(option.long ?? ''))
                .map(option => ({ name: `${command.path.join(' ')} ${option.long}`, hidden: option.hidden })),
        );

        expect(spellings, WHY).toEqual([
            ...CONSOLE_PROJECT_COMMANDS.map(name => ({ name: `${name} --project`, hidden: false })),
            ...PROJECT_ALIASES.map(name => ({ name, hidden: true })),
        ]);
        // The manifest is what the reference, `vendure commands` and the Developer MCP list.
        for (const { name, options } of commands) {
            expect(options.has('consoleProject'), `vendure ${name}. ${WHY}`).toBe(false);
        }
    });

    it('names the project directory --dir, and nothing else --dir', () => {
        for (const { name, options, projectInput } of commands) {
            if (projectInput) {
                expect(options.has('dir'), `vendure ${name} selects a project without --dir. ${WHY}`).toBe(
                    true,
                );
            }
            for (const [field, description] of options) {
                expect(
                    PROJECT_DIRECTORY.test(description),
                    `The field "${field}" of vendure ${name}: "${description}". ${WHY}`,
                ).toBe(field === 'dir');
            }
        }
    });

    it('says to use --dir when a command that has it gets --project', () => {
        const program = new Command();
        registerMcpCommand(program);
        const mcp = program.commands[0];

        for (const refused of ["'--project'", "'--project=apps/server'"]) {
            expect(
                explainProjectFlag(mcp, `error: unknown option ${refused}\n(Did you mean --mode?)\n`),
            ).toBe(
                `error: unknown option ${refused}. --project is reserved for a Vendure Cloud or Console project. ` +
                    'Use --dir <dir> to select the directory of the Vendure project.\n',
            );
        }
        expect(explainProjectFlag(mcp, "error: unknown option '--projects'\n")).toBe(
            "error: unknown option '--projects'\n",
        );
        expect(explainProjectFlag(new Command('doctor'), "error: unknown option '--project'\n")).toBe(
            "error: unknown option '--project'\n",
        );
    });

    it('refuses a project in the input document of a command that takes dir', () => {
        const command = (name: string) =>
            coreCommands.find(candidate => candidate.path.join(' ') === name) as ManifestCommand;

        // A Developer MCP caller has input fields and no flags.
        expect(misplacedProjectInput(command('build'), { project: 'apps/server' })).toBe(
            '"project" is not an input of "build". It is reserved for a Vendure Cloud or Console project. ' +
                'Use the input "dir" to select the directory of the Vendure project.',
        );
        expect(misplacedProjectInput(command('build'), { dir: 'apps/server' })).toBeUndefined();
        expect(misplacedProjectInput(command('console link'), { project: 'storefront' })).toBeUndefined();
    });

    it('refuses the consoleProject input of console link, which was renamed to project', () => {
        const link = coreCommands.find(({ path }) => path.join(' ') === 'console link') as ManifestCommand;

        expect(misplacedProjectInput(link, { consoleProject: 'storefront' })).toBe(
            '"consoleProject" is not an input of "console link". Use the input "project" to name the Console Project.',
        );
    });
});
