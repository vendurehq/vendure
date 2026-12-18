import { cancel, intro, isCancel, log, outro, select, text } from '@clack/prompts';
import pc from 'picocolors';

import { exitCliCommand, rethrowCliCommandExit } from '../../shared/cli-command-exit.js';
import { abortIfNonInteractive, withInteractiveTimeout } from '../../utilities/utils.js';

const cancelledMessage = 'Schema generation cancelled.';
const schemaExamples = ['vendure schema --api admin', 'vendure schema --api shop --format json'];
const schemaInteractiveTimeoutOptions = {
    examples: schemaExamples,
    helpCommands: ['vendure schema --help'],
};

export interface SchemaOptions {
    api: 'admin' | 'shop';
    format?: 'sdl' | 'json';
    fileName?: string;
    outputDir?: string;
    /** Specify the path to a custom Vendure config file */
    config?: string;
    /**
     * The directory of the Vendure project, for a monorepo with several. Defaults to the project
     * of `config`, or else the project at the working directory.
     */
    project?: string;
}

/**
 * This command is used to generate a schema file for use with other GraphQL tools
 * such as IDE plugins.
 */
export async function schemaCommand(options?: SchemaOptions) {
    // Check if any non-interactive options are provided
    if (options?.api) {
        // Non-interactive mode
        await handleNonInteractiveMode(options);
        return;
    }

    // Interactive mode (original behavior)
    await handleInteractiveMode(options);
}

async function handleNonInteractiveMode(options: SchemaOptions) {
    try {
        process.env.VENDURE_RUNNING_IN_CLI = 'true';
        const { generateSchema } = await import('./generate-schema/generate-schema.js');
        await generateSchema(options);
    } catch (e: unknown) {
        rethrowCliCommandExit(e);
        logError(e);
        exitCliCommand(1);
    } finally {
        delete process.env.VENDURE_RUNNING_IN_CLI;
    }
}

async function handleInteractiveMode(options?: SchemaOptions) {
    if (abortIfNonInteractive('vendure schema', schemaExamples)) {
        return;
    }

    // eslint-disable-next-line no-console
    console.log(`\n`);
    intro(pc.blue('🛠️️ Generate a schema file of your GraphQL API'));

    const apiType: 'admin' | 'shop' | symbol = await withInteractiveTimeout(async () => {
        return await select({
            message: 'Which API should we target?',
            options: [
                { value: 'admin', label: 'Admin API' },
                { value: 'shop', label: 'Shop API' },
            ],
        });
    }, schemaInteractiveTimeoutOptions);

    if (isCancel(apiType)) {
        cancel(cancelledMessage);
        exitCliCommand(0);
    }

    const format: 'sdl' | 'json' | symbol = await withInteractiveTimeout(async () => {
        return await select({
            message: 'What format should we use for the schema?',
            options: [
                { value: 'sdl', label: 'SDL format (default)' },
                { value: 'json', label: 'JSON introspection query result' },
            ],
        });
    }, schemaInteractiveTimeoutOptions);

    if (isCancel(format)) {
        cancel(cancelledMessage);
        exitCliCommand(0);
    }
    const outputDir = await withInteractiveTimeout(async () => {
        return await text({
            message: 'Output directory:',
            initialValue: process.cwd(),
        });
    }, schemaInteractiveTimeoutOptions);
    if (isCancel(outputDir)) {
        cancel(cancelledMessage);
        exitCliCommand(0);
    }

    const fileName = await withInteractiveTimeout(async () => {
        const defaultBase = `schema${apiType === 'shop' ? '-shop' : ''}`;
        return await text({
            message: 'File name:',
            initialValue: format === 'sdl' ? `${defaultBase}.graphql` : `${defaultBase}.json`,
        });
    }, schemaInteractiveTimeoutOptions);

    if (isCancel(fileName)) {
        cancel(cancelledMessage);
        exitCliCommand(0);
    }
    try {
        process.env.VENDURE_RUNNING_IN_CLI = 'true';
        const { generateSchema } = await import('./generate-schema/generate-schema.js');
        await generateSchema({
            api: apiType,
            format,
            fileName,
            outputDir,
            config: options?.config,
            project: options?.project,
        });
        outro('✅ Done!');
    } catch (e: unknown) {
        rethrowCliCommandExit(e);
        logError(e);
        exitCliCommand(1);
    } finally {
        delete process.env.VENDURE_RUNNING_IN_CLI;
    }
}

function logError(error: unknown) {
    log.error(error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.stack) {
        log.error(error.stack);
    }
}
