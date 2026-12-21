import fs from 'fs-extra';
import path from 'node:path';

import { dependsOnVendure } from './project-root.js';

/**
 * Checks if the current working directory is a valid Vendure project directory.
 * This function centralizes the project validation logic used across CLI commands.
 */
export function isVendureProjectDirectory(): boolean {
    const cwd = process.cwd();

    const hasPackageJson = fs.existsSync(path.join(cwd, 'package.json'));
    const hasVendureConfig =
        fs.existsSync(path.join(cwd, 'vendure-config.ts')) ||
        fs.existsSync(path.join(cwd, 'vendure-config.js')) ||
        fs.existsSync(path.join(cwd, 'src/vendure-config.ts')) ||
        fs.existsSync(path.join(cwd, 'src/vendure-config.js'));

    if (hasPackageJson) {
        try {
            return dependsOnVendure(cwd) && hasVendureConfig;
        } catch {
            return false;
        }
    }

    return false;
}

export function validateVendureProjectDirectory(): void {
    if (!isVendureProjectDirectory()) {
        throw new Error(
            'Error: Not in a Vendure project directory. Please run this command from your Vendure project root.',
        );
    }
}

/**
 * What the host writes when a command that needs a project is run outside one.
 *
 * Names the directory that was searched, because the usual cause is being in
 * the wrong place rather than a broken project, and the path is what tells the
 * two apart.
 */
export function vendureProjectRequiredMessage(commandPath: string[], cwd: string = process.cwd()): string {
    return (
        `vendure ${commandPath.join(' ')} must be run from a Vendure project directory.\n` +
        `No package.json with a Vendure dependency was found in ${cwd} or any parent directory.\n`
    );
}
