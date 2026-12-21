import { CommandContext, fail } from '@vendure/common/lib/command';
import path from 'node:path';

import {
    configErrorResult,
    describeConfigSource,
    loadProjectConfig,
} from '../../shared/load-project-config.js';
import { withCoreRunningInCli } from '../../shared/project-core.js';

import { schemaErrors } from './schema.errors.js';

type SchemaInput = {
    api: 'admin' | 'shop';
    schemaFormat: 'sdl' | 'json';
    out?: string;
    fileName?: string;
    config?: string;
};

/**
 * Writes the schema of one GraphQL API of the project. The host runs it in the project that
 * `--project` or `--config` selects, so `ctx.cwd` is its directory, and the paths the caller gave
 * are absolute.
 */
export async function run(input: SchemaInput, ctx: CommandContext) {
    const { absoluteIfExists, resetProjectConfig, writeSchema } =
        await import('./generate-schema/generate-schema.js');
    let loaded;
    try {
        resetProjectConfig();
        loaded = await withCoreRunningInCli(() =>
            loadProjectConfig({
                cwd: ctx.cwd,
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
                outputDir: path.resolve(ctx.cwd, input.out ?? '.'),
            }),
        );
        return { api: input.api, schemaFormat: input.schemaFormat, file };
    } catch (e) {
        return fail(schemaErrors.generateFailed, { message: e instanceof Error ? e.message : String(e) });
    }
}
