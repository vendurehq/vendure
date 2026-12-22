import { CREATE_RECORD_PATH } from '@vendure/common/lib/create-record';
import fs from 'fs-extra';
import path from 'node:path';

import { CreateError } from './errors.js';
import { SERVER_WORKSPACE_DIR } from './project-files.js';

const CONFIG_FILES = [
    'src/vendure-config.ts',
    'src/vendure-config.js',
    'vendure-config.ts',
    'vendure-config.js',
];

/**
 * Create only makes new projects. Throws when `directory`, or a directory above it, is a Vendure
 * project. The search ends at the root of the git repository.
 */
export function refuseExistingProject(directory: string): void {
    const project = findVendureProject(directory);
    if (project) {
        throw new CreateError(
            'create.existing-vendure-project',
            `${project} is already a Vendure project. Create only makes new projects, so nothing was changed.`,
            'To make another project, run create outside this directory.',
        );
    }
}

function findVendureProject(directory: string): string | undefined {
    for (let dir = directory; ; dir = path.dirname(dir)) {
        if (isVendureProject(dir) || isVendureProject(path.join(dir, SERVER_WORKSPACE_DIR))) {
            return dir;
        }
        if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

/** Made by create 4, or a config next to a package.json with `@vendure/core`, as earlier versions wrote. */
function isVendureProject(dir: string): boolean {
    return (
        fs.existsSync(path.join(dir, CREATE_RECORD_PATH)) ||
        (CONFIG_FILES.some(file => fs.existsSync(path.join(dir, file))) && dependsOnCore(dir))
    );
}

function dependsOnCore(dir: string): boolean {
    try {
        const pkg = fs.readJsonSync(path.join(dir, 'package.json')) as Record<
            'dependencies' | 'devDependencies',
            Record<string, string> | undefined
        >;
        return !!(pkg.dependencies?.['@vendure/core'] ?? pkg.devDependencies?.['@vendure/core']);
    } catch {
        // No package.json, or one that is not valid JSON.
        return false;
    }
}
