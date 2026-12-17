import { log } from '@clack/prompts';
import type { RuntimeVendureConfig } from '@vendure/core';

import { runConfigCheck } from './checks/config-check.js';
import { runDatabaseCheck } from './checks/database-check.js';
import { runDependencyCheck } from './checks/dependency-check.js';
import { runProductionCheck } from './checks/production-check.js';
import { runProjectCheck } from './checks/project-check.js';
import { runSchemaCheck } from './checks/schema-check.js';
import { runTypeScriptCheck } from './checks/typescript-check.js';
import { formatConsoleReport } from './formatters/console-formatter.js';
import { formatJsonReport } from './formatters/json-formatter.js';
import { CheckResult, DoctorOptions, DoctorReport } from './types.js';

const ALL_CHECKS = ['project', 'dependencies', 'typescript', 'config', 'schema', 'database'] as const;
const VALID_PROFILES = ['production'] as const;

/**
 * Entry point for the `vendure doctor` command.
 * Runs diagnostic checks on a Vendure project and reports results.
 */
export async function doctorCommand(options?: DoctorOptions) {
    const report = await collectDoctorReport(options, message => log.warn(message));
    return outputReport(report, options);
}

/**
 * Runs the checks and returns the report without printing it. Warnings about the options go to
 * `warn`, so the caller decides where they are shown.
 */
export async function collectDoctorReport(
    options: DoctorOptions | undefined,
    warn: (message: string) => void,
    signal?: AbortSignal,
): Promise<DoctorReport> {
    const checksToRun = resolveChecks(options?.check, warn);
    validateProfile(options?.profile, warn);

    const results: CheckResult[] = [];
    let loadedConfig: RuntimeVendureConfig | undefined;
    let packageManager: string | undefined;
    let vendureVersion: string | undefined;

    // Check 1: Project detection & config discovery
    if (checksToRun.includes('project')) {
        const projectResult = await runProjectCheck(options?.config);
        results.push(projectResult);
        packageManager = projectResult.packageManager;

        // If project check fails, skip remaining checks that depend on it
        if (projectResult.status === 'fail' && checksToRun.length > 1) {
            for (const check of checksToRun.filter(c => c !== 'project')) {
                results.push({
                    name: capitalize(check),
                    status: 'skip',
                    message: 'Skipped due to project check failure',
                });
            }
            if (options?.profile === 'production') {
                results.push({
                    name: 'Production',
                    status: 'skip',
                    message: 'Skipped due to project check failure',
                });
            }
            return buildReport(results, options, { vendureVersion, packageManager });
        }
    }

    // Check 2: Dependency version alignment, singleton duplication, DB driver.
    // Uses require.resolve for version alignment and DB driver (handles hoisting),
    // and a tree scan for duplicate detection.
    if (checksToRun.includes('dependencies')) {
        results.push(await runDependencyCheck());
    }

    // Check 3: tsconfig compatibility with TypeScript 7
    if (checksToRun.includes('typescript')) {
        results.push(runTypeScriptCheck());
    }

    // Check 4: Config loading, validation, plugin compatibility
    if (checksToRun.includes('config')) {
        const configResult = await runConfigCheck(options?.config, signal);
        results.push(configResult.check);
        loadedConfig = configResult.config;
        vendureVersion = configResult.vendureVersion;

        // If config check fails, skip checks that depend on a loaded config
        if (configResult.check.status === 'fail') {
            const configDependentChecks = ['schema', 'database'];
            for (const check of configDependentChecks.filter(c => checksToRun.includes(c))) {
                results.push({
                    name: capitalize(check),
                    status: 'skip',
                    message: 'Skipped due to config check failure',
                });
            }
            if (options?.profile === 'production') {
                results.push({
                    name: 'Production',
                    status: 'skip',
                    message: 'Skipped due to config check failure',
                });
            }
            return buildReport(results, options, { vendureVersion, packageManager });
        }
    }

    // Check 5: GraphQL schema generation
    if (checksToRun.includes('schema')) {
        if (loadedConfig) {
            results.push(await runSchemaCheck(loadedConfig));
        } else {
            results.push({
                name: 'Schema',
                status: 'skip',
                message: 'Skipped (config check must run first)',
            });
        }
    }

    // Check 6: Database connectivity
    if (checksToRun.includes('database')) {
        if (loadedConfig) {
            results.push(await runDatabaseCheck(loadedConfig));
        } else {
            results.push({
                name: 'Database',
                status: 'skip',
                message: 'Skipped (config check must run first)',
            });
        }
    }

    // Check 7: Production profile checks (only with --profile production)
    if (options?.profile === 'production') {
        if (loadedConfig) {
            results.push(await runProductionCheck(loadedConfig));
        } else {
            results.push({
                name: 'Production',
                status: 'skip',
                message: 'Skipped (config check must run first)',
            });
        }
    }

    return buildReport(results, options, { vendureVersion, packageManager });
}

function resolveChecks(checkFlags: string[] | undefined, warn: (message: string) => void): string[] {
    if (!checkFlags || checkFlags.length === 0) {
        return [...ALL_CHECKS];
    }
    const valid = checkFlags.filter(c => (ALL_CHECKS as readonly string[]).includes(c));
    const invalid = checkFlags.filter(c => !(ALL_CHECKS as readonly string[]).includes(c));
    if (invalid.length > 0) {
        warn(`Unknown check(s): ${invalid.join(', ')}. Valid checks: ${ALL_CHECKS.join(', ')}`);
    }
    return valid;
}

function validateProfile(profile: string | undefined, warn: (message: string) => void): void {
    if (profile && !(VALID_PROFILES as readonly string[]).includes(profile)) {
        warn(`Unknown profile: ${profile}. Valid profiles: ${VALID_PROFILES.join(', ')}`);
    }
}

function buildReport(
    checks: CheckResult[],
    options?: DoctorOptions,
    meta?: { vendureVersion?: string; packageManager?: string },
): DoctorReport {
    const hasFail = checks.some(c => c.status === 'fail');
    const hasWarn = checks.some(c => c.status === 'warn');
    const overallStatus = hasFail || (options?.strict && hasWarn) ? 'failed' : 'passed';

    return {
        vendureVersion: meta?.vendureVersion,
        nodeVersion: process.version,
        packageManager: meta?.packageManager,
        checks,
        overallStatus,
    };
}

function outputReport(report: DoctorReport, options?: DoctorOptions): number {
    if (options?.format === 'json') {
        formatJsonReport(report);
    } else {
        formatConsoleReport(report);
    }

    return report.overallStatus === 'failed' ? 1 : 0;
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}
