import fs from 'fs-extra';
import { randomUUID } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';

import { findGitRoot, projectRootOrThrow, resolveProjectRoot } from '../../shared/project-root.js';

import { ConsoleCliError } from './console-cli-error.js';
import {
    ConsoleOrigins,
    DEFAULT_CONSOLE_API_URL,
    DEFAULT_CONSOLE_URL,
    trustedConsoleOrigins,
} from './console-origins.js';
import { exactObjectValue, nonEmptyString, objectValue, uuid } from './project-link-validation.js';

export const PROJECT_LINK_MANIFEST_RELATIVE_PATH = path.join('.vendure', 'project.json');

interface ProjectLinkManifestIdentity {
    project: { id: string; name: string };
    account: { id: string; name: string };
    link: { id: string; protocolVersion: 1 };
}

/** The Project Link Manifest contract. */
export interface ProjectLinkManifest extends ProjectLinkManifestIdentity {
    schemaVersion: 1;
    console?: ConsoleOrigins;
}

export type ManifestReadResult =
    | { kind: 'missing'; path: string }
    | { kind: 'valid'; path: string; manifest: ProjectLinkManifest }
    | { kind: 'invalid'; path: string; reason: string };

export interface AtomicFileOperations {
    mkdir: typeof fsPromises.mkdir;
    open: typeof fsPromises.open;
    rename: typeof fsPromises.rename;
    unlink: typeof fsPromises.unlink;
}

const defaultFileOperations: AtomicFileOperations = {
    mkdir: fsPromises.mkdir,
    open: fsPromises.open,
    rename: fsPromises.rename,
    unlink: fsPromises.unlink,
};

/**
 * The Vendure project a `vendure console` command works on: the one `project` names, or else the
 * one found from `cwd`. Refuses a project when a Project Link Manifest above it belongs to another.
 */
export function resolveConsoleProjectRoot(cwd: string, selectedProject?: string): string {
    const resolvedCwd = realDirectory(cwd, 'Current working directory');
    let projectRoot: string;

    if (selectedProject) {
        projectRoot = realDirectory(path.resolve(resolvedCwd, selectedProject), 'Selected project');
        const selected = resolveProjectRoot(resolvedCwd, { project: selectedProject });
        if (selected.kind !== 'found') {
            throw new ConsoleCliError(
                `${projectRoot} is not a Vendure project with a direct @vendure/core dependency.`,
            );
        }
    } else {
        const found = resolveProjectRoot(resolvedCwd);
        if (found.kind === 'not-found') {
            throw new ConsoleCliError(
                'Could not find a Vendure project. Run this command from a project that depends on @vendure/core, or pass its path as project.' +
                    projectDirectoryHint(resolvedCwd, found.hints),
            );
        }
        if (found.kind === 'ambiguous') {
            throw new ConsoleCliError(
                `Multiple Vendure projects were found:\n${found.candidates
                    .map(candidate => `   ${candidate}`)
                    .join('\n')}\nPass the path of one of them as project.`,
            );
        }
        projectRoot = projectRootOrThrow(found, resolvedCwd);
    }

    assertNoCrossRootManifest(resolvedCwd, projectRoot);
    return projectRoot;
}

/** Names the likely project directories, to pass as `project`. Empty when there are none. */
function projectDirectoryHint(cwd: string, hints: string[]): string {
    const relative = hints.map(hint => path.relative(cwd, hint));
    if (relative.length === 0) {
        return '';
    }
    if (relative.length === 1) {
        return `\nFound a Vendure project in \`${relative[0]}\`. Run the command there, or pass \`${relative[0]}\` as project.`;
    }
    const list = relative.map(hint => `   ${hint}`).join('\n');
    return `\nFound Vendure projects in:\n${list}\nRun the command in one of them, or pass its path as project, for example \`${relative[0]}\`.`;
}

export function getProjectLinkManifestPath(projectRoot: string): string {
    return path.join(projectRoot, PROJECT_LINK_MANIFEST_RELATIVE_PATH);
}

export function readProjectLinkManifest(projectRoot: string): ManifestReadResult {
    const manifestPath = getProjectLinkManifestPath(projectRoot);
    if (!fs.existsSync(manifestPath)) {
        return { kind: 'missing', path: manifestPath };
    }

    let value: unknown;
    try {
        value = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
        return {
            kind: 'invalid',
            path: manifestPath,
            reason: 'The file is not valid JSON.',
        };
    }
    try {
        return { kind: 'valid', path: manifestPath, manifest: parseProjectLinkManifest(value) };
    } catch (error) {
        return {
            kind: 'invalid',
            path: manifestPath,
            reason: error instanceof Error ? error.message : 'The manifest is invalid.',
        };
    }
}

export function parseProjectLinkManifest(value: unknown, expectedLinkId?: string): ProjectLinkManifest {
    const candidate = objectValue(value, 'The manifest must be an object.');
    if (candidate.schemaVersion !== 1) {
        throw new ConsoleCliError('The manifest schemaVersion must be 1.');
    }
    const hasConsole = Object.prototype.hasOwnProperty.call(candidate, 'console');
    const root = exactObject(
        candidate,
        hasConsole
            ? ['schemaVersion', 'project', 'account', 'link', 'console']
            : ['schemaVersion', 'project', 'account', 'link'],
        'manifest',
    );

    const project = identityObject(root.project, 'project');
    const account = identityObject(root.account, 'account');
    const link = exactObject(root.link, ['id', 'protocolVersion'], 'link');
    const linkId = uuid(link.id, 'The link.id must be a UUID.');
    if (link.protocolVersion !== 1) {
        throw new ConsoleCliError('The manifest link.protocolVersion must be 1.');
    }
    if (expectedLinkId && linkId !== expectedLinkId) {
        throw new ConsoleCliError('The approved manifest does not match the created link request.');
    }

    const identity: ProjectLinkManifestIdentity = {
        project,
        account,
        link: { id: linkId, protocolVersion: 1 },
    };
    if (!hasConsole) {
        return { schemaVersion: 1, ...identity };
    }
    const console = exactObject(root.console, ['appOrigin', 'apiOrigin'], 'console');
    return {
        schemaVersion: 1,
        ...identity,
        console: trustedConsoleOrigins({
            appOrigin: nonEmptyString(console.appOrigin, 'The console.appOrigin must be a non-empty string.'),
            apiOrigin: nonEmptyString(console.apiOrigin, 'The console.apiOrigin must be a non-empty string.'),
        }),
    };
}

export function consoleOriginsForManifest(manifest: ProjectLinkManifest): ConsoleOrigins {
    return manifest.console
        ? { ...manifest.console }
        : { appOrigin: DEFAULT_CONSOLE_URL, apiOrigin: DEFAULT_CONSOLE_API_URL };
}

export function withConsoleOrigins(
    manifest: ProjectLinkManifest,
    console: ConsoleOrigins,
): ProjectLinkManifest {
    return {
        schemaVersion: 1,
        project: { ...manifest.project },
        account: { ...manifest.account },
        link: { ...manifest.link },
        console: trustedConsoleOrigins(console),
    };
}

export async function writeProjectLinkManifestAtomic(
    projectRoot: string,
    manifest: ProjectLinkManifest,
    operations: AtomicFileOperations = defaultFileOperations,
): Promise<string> {
    const manifestPath = getProjectLinkManifestPath(projectRoot);
    const manifestDir = path.dirname(manifestPath);
    const temporaryPath = path.join(manifestDir, `.project-${randomUUID()}.tmp`);
    let handle: Awaited<ReturnType<typeof fsPromises.open>> | undefined;

    try {
        await operations.mkdir(manifestDir, { recursive: true });
        handle = await operations.open(temporaryPath, 'wx', 0o600);
        await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        await handle.sync();
        await handle.close();
        handle = undefined;
        await operations.rename(temporaryPath, manifestPath);
        return manifestPath;
    } catch (error) {
        if (handle) {
            await handle.close().catch(() => undefined);
        }
        await operations.unlink(temporaryPath).catch(() => undefined);
        const detail = error instanceof Error ? error.message : String(error);
        throw new ConsoleCliError(`Could not write ${manifestPath} atomically: ${detail}`);
    }
}

export function removeProjectLinkManifest(projectRoot: string): void {
    fs.unlinkSync(getProjectLinkManifestPath(projectRoot));
}

function assertNoCrossRootManifest(cwd: string, projectRoot: string): void {
    const targetManifest = getProjectLinkManifestPath(projectRoot);
    const boundary = findManifestSearchBoundary(cwd, projectRoot);
    let current = cwd;
    while (true) {
        const ancestorManifest = getProjectLinkManifestPath(current);
        if (
            fs.existsSync(ancestorManifest) &&
            path.resolve(ancestorManifest) !== path.resolve(targetManifest)
        ) {
            throw new ConsoleCliError(
                [
                    'A Project Link Manifest exists outside the selected Vendure project.',
                    `   Existing: ${ancestorManifest}`,
                    `   Selected: ${projectRoot}`,
                    'Run the command from the intended project directory.',
                ].join('\n'),
            );
        }
        if (current === boundary) {
            return;
        }
        current = path.dirname(current);
    }
}

function findManifestSearchBoundary(cwd: string, projectRoot: string): string {
    const gitRoot = findGitRoot(cwd);
    if (gitRoot && pathsOverlap(gitRoot, projectRoot)) {
        return gitRoot;
    }
    if (isPathWithin(cwd, projectRoot)) {
        return cwd;
    }
    if (isPathWithin(projectRoot, cwd)) {
        return projectRoot;
    }
    return cwd;
}

function pathsOverlap(first: string, second: string): boolean {
    return isPathWithin(first, second) || isPathWithin(second, first);
}

function isPathWithin(parent: string, candidate: string): boolean {
    const relative = path.relative(parent, candidate);
    return (
        relative === '' ||
        (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
    );
}

function realDirectory(directory: string, label: string): string {
    try {
        const realPath = fs.realpathSync(directory);
        if (!fs.statSync(realPath).isDirectory()) {
            throw new ConsoleCliError('not a directory');
        }
        return realPath;
    } catch {
        throw new ConsoleCliError(`${label} does not exist or is not a directory: ${directory}`);
    }
}

function identityObject(value: unknown, label: string): { id: string; name: string } {
    const object = exactObject(value, ['id', 'name'], label);
    return {
        id: uuid(object.id, `The ${label}.id must be a UUID.`),
        name: nonEmptyString(object.name, `The ${label}.name must be a non-empty string.`),
    };
}

function exactObject(value: unknown, keys: string[], label: string): Record<string, unknown> {
    return exactObjectValue(
        value,
        keys,
        `The ${label} must be an object.`,
        `The ${label} contains unexpected or missing fields.`,
    );
}
