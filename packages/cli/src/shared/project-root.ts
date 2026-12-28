import fs from 'node:fs';
import path from 'node:path';

import {
    findWorkspacePackageJsonsWithDependency,
    hasWorkspaceMarker,
    MONOREPO_PACKAGE_DIRS,
} from '../utilities/monorepo-utils.js';

import { walkUp } from './walk-up.js';

/** The Vendure project a command works on, or why there is none. */
export type ProjectRootResult =
    | { kind: 'found'; dir: string }
    /** `project` names a directory that is not a Vendure project. `expected` says what the rule asks for. */
    | { kind: 'invalid'; dir: string; expected: string }
    /** A workspace holds several projects and nothing selects one. `candidates` are absolute. */
    | { kind: 'ambiguous'; root: string; candidates: string[] }
    /** `hints` are the projects that are direct children of the directory, which are not selected. */
    | { kind: 'not-found'; hints: string[] };

export interface ResolveProjectRootOptions {
    /** The `--project` option: the project directory, resolved against `cwd`. It is not searched for. */
    project?: string;
    /**
     * The `--config` option of a command that takes one: the project the config file belongs to is
     * used when `project` is not given. A config that is not an existing file selects no project.
     */
    config?: string;
    /**
     * What makes a directory a project. `core` is a package.json that depends on `@vendure/core`.
     * `vendure` is any dependency in the Vendure scope, which also covers a plugin repository or a
     * project that only has the starter package. A function decides for itself.
     */
    accept?: 'core' | 'vendure' | ((dir: string) => boolean);
    /**
     * Where to look below a directory for the projects of its workspace, as a monorepo root has
     * several: the workspace members and the packages in the conventional folders. `start` looks
     * below `cwd` only. `ancestors` also looks below each workspace root and the git root above
     * `cwd`, as a client of the Developer MCP starts in any folder of the repository. `false`
     * looks nowhere, which answers only "is `cwd` inside a project". Default `start`.
     */
    workspaces?: 'start' | 'ancestors' | false;
    /**
     * Whether the walk up from `cwd` ends at the root of the git working tree. A Developer MCP
     * server starts in whatever folder the client opened, and must not take an unrelated project
     * above the repository for the one it serves.
     */
    stopAtGitRoot?: boolean;
}

const VENDURE_SCOPE = '@vendure/';

/** What the rule `accept` asks of a directory, for the message about one that fails it. */
function expectedProject(accept: ResolveProjectRootOptions['accept']): string {
    if (accept === 'vendure') {
        return 'a package.json with a dependency in the @vendure scope';
    }
    if (typeof accept === 'function') {
        return 'a directory that the command accepts as its project';
    }
    return 'a package.json with an @vendure/core dependency';
}

/**
 * The loose question "is `cwd` anywhere inside a Vendure project", which separates a global CLI run
 * from a home directory from a run inside a project. Any Vendure dependency counts, and it does not
 * look into workspaces. It is not a promise that a command can succeed: a command with stricter
 * needs still checks for itself.
 */
export const INSIDE_VENDURE_PROJECT: ResolveProjectRootOptions = { accept: 'vendure', workspaces: false };

/** The directory of a found project, or `undefined` for any other result. */
export function projectRootDir(result: ProjectRootResult): string | undefined {
    return result.kind === 'found' ? result.dir : undefined;
}

/**
 * The one place that finds the Vendure project root, for every command. Order of rules:
 *
 * 1. `project`, then the project of the `config` file: used as given, never searched for.
 * 2. From `cwd` towards the filesystem root (or the git root): the nearest directory that is a
 *    project. At `cwd`, at a directory that declares a workspace and at the git root, the projects
 *    below it are also looked at: one is the project, more than one is ambiguous.
 *
 * Paths are returned with symlinks resolved.
 */
export function resolveProjectRoot(cwd: string, options: ResolveProjectRootOptions = {}): ProjectRootResult {
    const accept = acceptor(options.accept);
    const start = realpath(cwd);
    if (options.project !== undefined) {
        const selected = realpath(path.resolve(start, options.project));
        return isDirectory(selected) && accept(selected)
            ? { kind: 'found', dir: selected }
            : { kind: 'invalid', dir: selected, expected: expectedProject(options.accept) };
    }
    if (options.config !== undefined) {
        const configFile = path.resolve(start, options.config);
        // A config that is not a path of its own, such as a file name to find in the project,
        // names no project.
        if (fs.existsSync(configFile)) {
            const owner = walkUp(path.dirname(realpath(configFile)), accept);
            if (owner) {
                return { kind: 'found', dir: owner };
            }
        }
    }
    const gitRoot = options.stopAtGitRoot ? findGitRoot(start) : undefined;
    let dir = start;
    for (;;) {
        if (accept(dir)) {
            return { kind: 'found', dir };
        }
        const look =
            options.workspaces === 'ancestors'
                ? dir === start || dir === gitRoot || hasWorkspaceMarker(dir)
                : options.workspaces !== false && dir === start;
        if (look) {
            const candidates = projectsBelow(dir, accept);
            if (candidates.length === 1) {
                return { kind: 'found', dir: candidates[0] };
            }
            if (candidates.length > 1) {
                return { kind: 'ambiguous', root: dir, candidates };
            }
        }
        const parent = path.dirname(dir);
        if (dir === gitRoot || parent === dir) {
            return {
                kind: 'not-found',
                hints: options.workspaces === false ? [] : childProjects(start, accept),
            };
        }
        dir = parent;
    }
}

/** A workspace has several projects and nothing selects one. */
export class AmbiguousVendureProjectError extends Error {}

/**
 * The directory of a found project. Any other result throws an error that names the directory that
 * was searched and the `--project` option that selects a project.
 */
export function projectRootOrThrow(result: ProjectRootResult, cwd: string): string {
    switch (result.kind) {
        case 'found':
            return result.dir;
        case 'invalid':
            throw new Error(`Invalid --project directory "${result.dir}". Expected ${result.expected}.`);
        case 'ambiguous':
            throw new AmbiguousVendureProjectError(
                `Multiple Vendure projects found in "${result.root}": ${result.candidates
                    .map(candidate => path.relative(result.root, candidate))
                    .join(', ')}. Use --project <dir> to select one.`,
            );
        default:
            throw new Error(
                `No Vendure project found in "${cwd}". Use --project <dir> to select a project directory.`,
            );
    }
}

/**
 * The top directory of the git working tree `dir` is in, with symlinks resolved, or `undefined`
 * outside one: the nearest directory with a `.git` entry. In a git worktree, or a submodule, that
 * entry is a file, and the worktree's own directory is the top. Reading the directories, rather
 * than running git, needs no git on the PATH and prints nothing.
 */
export function findGitRoot(dir: string): string | undefined {
    return walkUp(realpath(dir), current => fs.existsSync(path.join(current, '.git')));
}

/** Whether the package.json in `dir` depends on `@vendure/core`. */
export function dependsOnCore(dir: string): boolean {
    return readDependencyNames(dir).includes('@vendure/core');
}

/** Whether the package.json in `dir` depends on any Vendure package. */
export function dependsOnVendure(dir: string): boolean {
    return readDependencyNames(dir).some(name => name === 'vendure' || name.startsWith(VENDURE_SCOPE));
}

/**
 * The directories below `root` that are projects: its workspace members, and the packages one level
 * down in the conventional package folders (including scoped folders such as `@acme`). The folders
 * cover workspaces that package.json does not declare, such as pnpm's
 * `pnpm-workspace.yaml`. Absolute, symlinks resolved, sorted.
 */
function projectsBelow(root: string, accept: (dir: string) => boolean): string[] {
    const projects = new Set<string>();
    const consider = (dir: string) => {
        if (isDirectory(dir) && accept(dir)) {
            projects.add(realpath(dir));
        }
    };
    for (const file of findWorkspacePackageJsonsWithDependency(root, '@vendure/core')) {
        consider(path.dirname(file));
    }
    for (const group of MONOREPO_PACKAGE_DIRS) {
        for (const entry of readDirectories(path.join(root, group))) {
            consider(entry);
            if (path.basename(entry).startsWith('@')) {
                readDirectories(entry).forEach(consider);
            }
        }
    }
    return [...projects].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The direct children of `root` that are projects. They are named in errors, never selected. */
function childProjects(root: string, accept: (dir: string) => boolean): string[] {
    return readDirectories(root)
        .filter(
            entry =>
                !['node_modules'].includes(path.basename(entry)) && !path.basename(entry).startsWith('.'),
        )
        .filter(entry => isDirectory(entry) && accept(entry))
        .map(realpath)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function acceptor(accept: ResolveProjectRootOptions['accept']): (dir: string) => boolean {
    if (typeof accept === 'function') {
        return accept;
    }
    return accept === 'vendure' ? dependsOnVendure : dependsOnCore;
}

function readDependencyNames(dir: string): string[] {
    try {
        const packageJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')) as Record<
            string,
            Record<string, string> | undefined
        >;
        return Object.keys({
            ...packageJson.dependencies,
            ...packageJson.devDependencies,
            ...packageJson.optionalDependencies,
        });
    } catch {
        return [];
    }
}

function readDirectories(dir: string): string[] {
    try {
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
            .map(entry => path.join(dir, entry.name));
    } catch {
        return [];
    }
}

function isDirectory(dir: string): boolean {
    try {
        return fs.statSync(dir).isDirectory();
    } catch {
        return false;
    }
}

function realpath(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}
