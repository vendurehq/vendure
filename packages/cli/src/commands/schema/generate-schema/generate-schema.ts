import { log } from '@clack/prompts';
import type { GraphQLTypesLoader as GraphQLTypesLoaderType } from '@nestjs/graphql';
import type { VendureConfig } from '@vendure/core';
import fs from 'fs-extra';
import path from 'node:path';

import { exitCliCommand, rethrowCliCommandExit } from '../../../shared/cli-command-exit.js';
import {
    describeConfigError,
    describeConfigSource,
    loadProjectConfig,
} from '../../../shared/load-project-config.js';
import { requireFromProjectCore, requireProjectCore } from '../../../shared/project-core.js';
import { resolveSchemaProjectDirectory } from '../../../shared/project-dir-flag.js';
import { openAnalyzedProject } from '../../../shared/shared-prompts.js';
import { type SchemaOptions } from '../schema.js';

const cancelledMessage = 'Generate schema cancelled';

export async function generateSchema(options: SchemaOptions) {
    // The project is found from the working directory, so the command works from inside the
    // selected project. Paths the user gave are relative to where they ran the command.
    const invocationDir = process.cwd();
    let enteredProject = false;
    try {
        const projectDir = resolveSchemaProjectDirectory(invocationDir, options);
        if (projectDir && path.resolve(projectDir) !== path.resolve(invocationDir)) {
            process.chdir(projectDir);
            enteredProject = true;
            log.info(`Using the Vendure project in ${projectDir}`);
        }
    } catch (e: unknown) {
        log.error(describeConfigError(e));
        exitCliCommand(1);
    }
    try {
        await generateSchemaInProject({
            ...options,
            config: absoluteIfExists(invocationDir, options.config),
            outputDir: path.resolve(invocationDir, options.outputDir ?? '.'),
        });
    } finally {
        if (enteredProject) {
            process.chdir(invocationDir);
        }
    }
}

/**
 * The absolute path of a file that exists relative to `cwd`. Any other value is returned as it
 * is, because it may be the end of the path of a config file in the project.
 */
function absoluteIfExists(cwd: string, file: string | undefined): string | undefined {
    if (file === undefined) {
        return undefined;
    }
    const absolute = path.resolve(cwd, file);
    return fs.existsSync(absolute) ? absolute : file;
}

async function generateSchemaInProject(options: SchemaOptions) {
    // The project's own Vendure. `setConfig` and `getConfig` read and write a
    // singleton held inside the package, and the project's `vendure-config.ts`
    // is compiled against the copy installed in the project. Loading a
    // different copy here would give the two of them separate singletons, so
    // the config written below would not be the config read back.
    const core = requireProjectCore();
    // The GraphQL that the project's core uses, for the same reason as core,
    // and for one more: the schema these functions are given was built by
    // core's copy. Two physical copies of the same version do not recognise
    // each other's types, so printing a core schema with any other copy fails
    // with "Cannot use GraphQLObjectType from another module or realm".
    const { getIntrospectionQuery, graphqlSync, printSchema } =
        requireFromProjectCore<typeof import('graphql')>('graphql');
    core.resetConfig();
    try {
        const config = await loadSchemaConfig(options.config);
        await core.setConfig(config);

        const apiType = options.api === 'shop' ? 'shop' : 'admin';
        const typePaths =
            apiType === 'shop' ? core.VENDURE_SHOP_API_TYPE_PATHS : core.VENDURE_ADMIN_API_TYPE_PATHS;

        const runtimeConfig = await core.runPluginConfigurations(core.getConfig());
        const { GraphQLTypesLoader } = requireFromProjectCore<{
            GraphQLTypesLoader: new () => GraphQLTypesLoaderType;
        }>('@nestjs/graphql');
        const typesLoader = new GraphQLTypesLoader();
        const schema = await core.getFinalVendureSchema({
            config: runtimeConfig,
            typePaths,
            typesLoader,
            apiType,
        });
        const format = options.format === 'json' ? 'json' : 'sdl';
        const ext = format === 'sdl' ? 'graphql' : 'json';
        const fileName = options.fileName ?? `schema${apiType === 'shop' ? '-shop' : ''}.${ext}`;
        const outFile = path.join(options.outputDir ?? process.cwd(), fileName);
        if (format === 'sdl') {
            fs.writeFileSync(outFile, printSchema(schema));
        } else {
            const jsonSchema = graphqlSync({
                schema,
                source: getIntrospectionQuery(),
            }).data;
            fs.writeFileSync(outFile, JSON.stringify(jsonSchema));
        }
        log.info(`Generated schema: ${outFile}`);
    } catch (e: unknown) {
        rethrowCliCommandExit(e);
        log.error(describeConfigError(e));
        exitCliCommand(1);
    }
}

/**
 * The project's config, from the config resolver of an enabled package, or else from the
 * `VendureConfig` in its source. `vendure schema` is not a `defineCommand` command, so it has no
 * signal for the resolver: a resolver it runs cannot be cancelled.
 */
async function loadSchemaConfig(configFile: string | undefined): Promise<VendureConfig> {
    const loaded = await loadProjectConfig({
        configFile,
        openProject: openAnalyzedProject({ cancelledMessage }),
    });
    log.info(`Using the VendureConfig from ${describeConfigSource(loaded)}`);
    return loaded.config;
}
