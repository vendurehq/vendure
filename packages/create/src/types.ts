import type { CreateRecordPackageManager, SeedAnswers } from '@vendure/common/lib/create-record';

import type { StorefrontId } from './storefront-starters.js';

export type PackageManager = CreateRecordPackageManager;

/** A base-data preset with its options, as the flags and prompts give it. */
export interface PresetChoice {
    name: string;
    options: Record<string, string>;
}

export type CliLogLevel = 'silent' | 'info' | 'verbose';

/** The agent clients create writes files for. */
export const AGENT_CLIENTS = ['claude', 'cursor', 'vscode', 'codex'] as const;
export type AgentClient = (typeof AGENT_CLIENTS)[number];
export const AGENT_CLIENT_LABELS: Record<AgentClient, string> = {
    claude: 'Claude Code',
    cursor: 'Cursor',
    vscode: 'VS Code',
    codex: 'Codex',
};

/**
 * Every choice create makes, resolved from the flags, the prompts and the defaults, and
 * validated before anything is written.
 */
export interface CreateOptions {
    /** The absolute path of the project directory. */
    projectDir: string;
    /** The project's package name, the basename of the directory. */
    name: string;
    packageManager: PackageManager;
    storefront: StorefrontId | null;
    /** The preset from `--preset` or its question. */
    preset: PresetChoice | null;
    /** The answers for the `CreateExtension`. `{}` without one. */
    answers: SeedAnswers;
    agents: AgentClient[];
    /** Whether to run the package manager's install. */
    install: boolean;
    /** Whether to initialise a git repository and make the initial commit. */
    git: boolean;
}

/** What create did with git. */
export type GitResult =
    | { status: 'committed' }
    | { status: 'skipped'; reason: string }
    | { status: 'failed'; reason: string };

/** The one document `--json` prints on success. */
export interface CreateResult {
    projectDir: string;
    packageManager: PackageManager;
    /** The agent files written, relative to the project directory, and the clients that failed. */
    agentFiles: { written: string[]; failed: Array<{ client: string; reason: string }> };
    git: GitResult;
    /** The closing message of the `CreateExtension`, if it has one. */
    message?: string;
    /** The commands to run next, one per line. */
    next: string[];
}
