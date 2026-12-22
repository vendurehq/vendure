import { cancel, intro, note, outro, spinner } from '@clack/prompts';
import { CommanderError } from 'commander';
import path from 'node:path';
import pc from 'picocolors';
import semver from 'semver';

import { OLDEST_NON_EOL_NODE_MAJOR, REQUIRED_NODE_VERSION, SELF_HOSTING_GUIDE_URL } from './constants.js';
import type { CreateExtension } from './create-extension.js';
import { CreateError, toCreateError } from './errors.js';
import { refuseExistingProject } from './existing-project.js';
import {
    buildProgram,
    isInteractive,
    parseSetFlags,
    RawCreateFlags,
    refuseExtensionFlags,
    resolveCreateOptions,
    resolveLogLevel,
} from './options.js';
import { readPresetCatalog } from './presets.js';
import { promptForMissing } from './prompts.js';
import { Reporter, runCreate } from './run-create.js';
import { CliLogLevel } from './types.js';

export interface MainContext {
    version: string;
    assetsDir: string;
    /** The implementation compiled into this build, if any. */
    extension?: CreateExtension;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
}

/**
 * Runs `@vendure/create` with the given arguments and returns the exit code. With `--json`, stdout
 * carries exactly one JSON document: the result, or `{error: {code, message, fix}}`.
 */
export async function main(argv: string[], context: MainContext): Promise<number> {
    const stdout = context.stdout ?? process.stdout;
    const stderr = context.stderr ?? process.stderr;
    const env = context.env ?? process.env;
    const cwd = context.cwd ?? process.cwd();
    const { extension } = context;
    const json = argv.includes('--json');
    const program = buildProgram(context.version, { hasExtension: !!extension })
        .exitOverride()
        .configureOutput({
            writeOut: text => (json ? stderr : stdout).write(text),
            writeErr: text => stderr.write(text),
            // Argument errors are reported below, as a CreateError.
            outputError: () => undefined,
        });

    let logLevel: CliLogLevel = 'info';
    // Set once the flags are parsed, so an error is shown the same way as the progress was.
    let interactive = false;
    try {
        refuseRemovedFlags(argv);
        try {
            program.parse(argv);
        } catch (e) {
            if (e instanceof CommanderError) {
                if (e.code === 'commander.helpDisplayed' || e.code === 'commander.version') {
                    return 0;
                }
                throw new CreateError(
                    'create.invalid-arguments',
                    e.message.replace(/^error: /, ''),
                    'Run with --help to see the options.',
                );
            }
            throw e;
        }
        let flags = program.opts<RawCreateFlags>();
        let projectDirectory = program.args[0] as string | undefined;
        logLevel = resolveLogLevel(flags);
        checkNodeVersion(process.version, stderr);

        if (!extension) {
            refuseExtensionFlags(flags);
        } else if (flags.list) {
            stdout.write(JSON.stringify((await extension.list?.()) ?? {}, null, 2) + '\n');
            return 0;
        }
        // Before the prompts, so nobody answers them for nothing.
        refuseExistingProject(path.resolve(cwd, projectDirectory ?? '.'));
        let answers = extension?.parseAnswers(parseSetFlags(flags.set)) ?? {};

        const presets = readPresetCatalog(context.assetsDir);
        interactive = isInteractive(flags);
        if (interactive) {
            intro(`Let's create a ${pc.blue(pc.bold('Vendure App'))} ✨ ${pc.dim(`v${context.version}`)}`);
            ({ projectDirectory, flags, answers } = await promptForMissing(projectDirectory, flags, presets, {
                extension,
                answers,
            }));
        }
        const options = resolveCreateOptions(projectDirectory, flags, {
            cwd,
            userAgent: env.npm_config_user_agent,
            presets,
            answers,
        });
        const result = await runCreate(options, {
            createVersion: context.version,
            assetsDir: context.assetsDir,
            extension,
            logLevel,
            reporter: interactive ? clackReporter() : streamReporter(stderr, logLevel),
            projectDirArg: projectDirectory ?? options.projectDir,
        });

        if (json) {
            stdout.write(JSON.stringify(result, null, 2) + '\n');
        } else if (interactive) {
            if (result.message) {
                note(result.message);
            }
            note(result.next.map(line => pc.cyan(line)).join('\n'), 'Next steps');
            outro(`Created ${pc.green(options.name)}. Happy hacking!`);
        } else if (logLevel !== 'silent') {
            const message = result.message ? `\n\n${result.message}\n\n` : ' ';
            const next = result.next.map(line => '  ' + line).join('\n');
            stderr.write(`\nCreated ${options.name}.${message}Next:\n${next}\n`);
        }
        return 0;
    } catch (e) {
        const error = toCreateError(e);
        if (json) {
            stdout.write(JSON.stringify(error.toJSON(), null, 2) + '\n');
        } else {
            const lines = [pc.red(`${error.message} (${error.code})`), ...(error.fix ? [error.fix] : [])];
            if (interactive && logLevel !== 'silent') {
                cancel(lines.join('\n'));
            } else {
                stderr.write(lines.join('\n') + '\n');
            }
        }
        return 1;
    }
}

/** The flags of the self-hosted create, which a v3 script may still pass, and what replaces them. */
const REMOVED_FLAGS: Record<string, string> = {
    '--ci': 'Use --yes to accept every default without prompts.',
    '--use-npm': 'Use --package-manager npm.',
    '--db':
        'Create writes a Vendure Cloud app, whose database `vendure dev` starts. To choose your own database, see ' +
        SELF_HOSTING_GUIDE_URL,
    '--with-storefront': 'Use --storefront nextjs.',
};

function refuseRemovedFlags(argv: string[]): void {
    for (const arg of argv) {
        const flag = arg.split('=')[0];
        if (REMOVED_FLAGS[flag]) {
            throw new CreateError(
                'create.flag-removed',
                `${flag} was removed in Vendure 4.`,
                REMOVED_FLAGS[flag],
            );
        }
    }
}

export function checkNodeVersion(currentVersion: string, stderr: NodeJS.WritableStream): void {
    if (!semver.satisfies(currentVersion, REQUIRED_NODE_VERSION)) {
        throw new CreateError(
            'create.node-version-unsupported',
            `You are running Node ${currentVersion}. Vendure requires Node ${REQUIRED_NODE_VERSION}.`,
            'Install a supported Node.js version: https://nodejs.org/en/download',
        );
    }
    if (semver.major(currentVersion) < OLDEST_NON_EOL_NODE_MAJOR) {
        stderr.write(
            pc.yellow(
                `You are running Node ${currentVersion}, which has reached end-of-life. ` +
                    'Consider upgrading to the current LTS release: https://nodejs.org/en/download\n',
            ),
        );
    }
}

function clackReporter(): Reporter {
    const s = spinner();
    // A running spinner holds an interval that keeps the process alive, so every exit path stops it.
    let running = false;
    return {
        start: message => {
            running = true;
            s.start(message);
        },
        stop: message => {
            running = false;
            s.stop(message);
        },
        fail: message => {
            if (running) {
                running = false;
                s.stop(message, 1);
            }
        },
    };
}

function streamReporter(stream: NodeJS.WritableStream, logLevel: CliLogLevel): Reporter {
    const write = (message: string) => {
        if (logLevel !== 'silent') {
            stream.write(`${message}\n`);
        }
    };
    return { start: () => undefined, stop: write, fail: () => undefined };
}

export const defaultAssetsDir = (): string => path.join(import.meta.dirname, '../assets');
