import { CommandContext, fail } from '@vendure/common/lib/command';
import path from 'node:path';

import {
    configErrorResult,
    describeConfigSource,
    loadProjectConfig,
} from '../../shared/load-project-config.js';
import { withCoreRunningInCli } from '../../shared/project-core.js';
import { resolveSchemaProjectDirectory } from '../../shared/project-dir-flag.js';
import { findVendureProjectRoot } from '../../shared/project-validation.js';

import { schemaErrors } from './schema.errors.js';

type SchemaInput = {
    api: 'admin' | 'shop';
    schemaFormat: 'sdl' | 'json';
    dir?: string;
    fileName?: string;
    config?: string;
    project?: string;
};

/**
 * Writes the schema of one GraphQL API of the project. The project is found from the working
 * directory, so the run moves into the selected project while it loads the config. Paths the
 * caller gave are relative to the directory the command ran in.
 */
export async function run(input: SchemaInput, ctx: CommandContext) {
    let projectDir: string | undefined;
    try {
        projectDir = resolveSchemaProjectDirectory(ctx.cwd, input);
    } catch (e) {
        return fail(schemaErrors.projectInvalid, { message: e instanceof Error ? e.message : String(e) });
    }
    if (projectDir === undefined && !findVendureProjectRoot(ctx.cwd)) {
        return fail(schemaErrors.noProject, {});
    }
    const enterProject = projectDir !== undefined && path.resolve(projectDir) !== path.resolve(ctx.cwd);
    const projectCwd = enterProject && projectDir ? projectDir : ctx.cwd;
    if (enterProject) {
        ctx.notice('info', `Using the Vendure project in ${projectCwd}`);
        // The config, and the code it loads, may resolve paths from the working directory.
        process.chdir(projectCwd);
    }
    try {
        const { absoluteIfExists, resetProjectConfig, writeSchema } =
            await import('./generate-schema/generate-schema.js');
        let loaded;
        try {
            resetProjectConfig();
            loaded = await withCoreRunningInCli(() =>
                loadProjectConfig({
                    cwd: projectCwd,
                    configFile: absoluteIfExists(ctx.cwd, input.config),
                    signal: ctx.signal,
                }),
            );
        } catch (e) {
            return configErrorResult(e, ctx.signal, schemaErrors.configUnreadable);
        }
        ctx.notice('info', `Using the VendureConfig from ${describeConfigSource(loaded)}`);
        try {
            const file = await withCoreRunningInCli(() =>
                writeSchema(loaded.config, {
                    api: input.api,
                    format: input.schemaFormat,
                    fileName: input.fileName,
                    outputDir: path.resolve(ctx.cwd, input.dir ?? '.'),
                }),
            );
            return { api: input.api, schemaFormat: input.schemaFormat, file };
        } catch (e) {
            return fail(schemaErrors.generateFailed, { message: e instanceof Error ? e.message : String(e) });
        }
    } finally {
        if (enterProject) {
            process.chdir(ctx.cwd);
        }
    }
}
