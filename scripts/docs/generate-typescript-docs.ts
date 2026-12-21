/* eslint-disable no-console */

import {
    generateTypescriptDocs,
    TypescriptDocsParser,
    type DocsSectionConfig,
} from '@vendure-io/docs-generator';
import fs from 'node:fs';
import path, { extname } from 'path';

const repoRoot = path.join(__dirname, '../../');
const outputRoot = path.join(repoRoot, 'docs/docs/reference');
const watchMode = !!process.argv.find(arg => arg === '--watch' || arg === '-w');

/**
 * The generator names the package of a declaration after the folder of its source file. The upgrade
 * code of core is imported from the entry point `@vendure/core/upgrade`, not `@vendure/core`, so
 * the declarations that `packages/core/src/upgrade.ts` exports get that package name instead.
 */
const UPGRADE_ENTRY = 'packages/core/src/upgrade.ts';
const UPGRADE_PACKAGE = '@vendure/core/upgrade';

/**
 * The repo-relative source file of a module that the upgrade entry re-exports from: a relative path,
 * or a module of `@vendure/common`, whose `lib/` is built from `src/`.
 */
function sourceFileOf(specifier: string): string {
    if (specifier.startsWith('.')) {
        return path.posix.join(path.posix.dirname(UPGRADE_ENTRY), `${specifier}.ts`);
    }
    const common = specifier.match(/^@vendure\/common\/lib\/(.+)$/);
    if (common) {
        return `packages/common/src/${common[1]}.ts`;
    }
    // Fail rather than leave the reference pages of these names with the wrong package
    throw new Error(`${UPGRADE_ENTRY} re-exports from ${specifier}, which this script cannot map to a file`);
}

/** The names that the upgrade entry exports, by the repo-relative path of the file that declares them. */
function readUpgradeExports(): Map<string, Set<string>> {
    const entryPath = path.join(repoRoot, UPGRADE_ENTRY);
    const source = fs.readFileSync(entryPath, 'utf-8');
    const exportsByFile = new Map<string, Set<string>>();
    for (const [, names, specifier] of source.matchAll(
        /export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g,
    )) {
        const file = sourceFileOf(specifier);
        const fileNames = exportsByFile.get(file) ?? new Set<string>();
        for (const name of names
            .split(',')
            .map(n => n.trim())
            .filter(Boolean)) {
            fileNames.add(name);
        }
        exportsByFile.set(file, fileNames);
    }
    if (!exportsByFile.size) {
        throw new Error(`Found no re-exports in ${UPGRADE_ENTRY}`);
    }
    return exportsByFile;
}

const upgradeExports = readUpgradeExports();
const parse = TypescriptDocsParser.prototype.parse;
TypescriptDocsParser.prototype.parse = function (filePaths) {
    const pages = parse.call(this, filePaths);
    for (const declaration of pages.flatMap(page => page.declarations)) {
        if (upgradeExports.get(declaration.sourceFile)?.has(declaration.title)) {
            declaration.packageName = UPGRADE_PACKAGE;
        }
    }
    return pages;
};

const sections: DocsSectionConfig[] = [
    {
        sourceDirs: ['packages/job-queue-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/core/src/', 'packages/common/src/', 'packages/testing/src/'],
        exclude: [/generated-shop-types/],
        outputPath: 'typescript-api',
    },
    {
        sourceDirs: ['packages/asset-server-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/email-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/mcp-plugin/src/', 'packages/mcp-sdk/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/harden-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/graphiql-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/telemetry-plugin/src/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/dashboard/plugin/'],
        outputPath: '',
    },
    {
        sourceDirs: ['packages/dashboard/src/', 'packages/dashboard/vite/'],
        outputPath: 'dashboard',
    },
];

generateTypescriptDocs(sections, {
    packagePrefix: '@vendure',
    repoRoot,
    outputRoot,
});

if (watchMode) {
    console.log(`Watching for changes to source files...`);
    sections.forEach(section => {
        section.sourceDirs.forEach(dir => {
            fs.watch(path.join(repoRoot, dir), { recursive: true }, (eventType, file) => {
                if (file && extname(file) === '.ts') {
                    console.log(`Changes detected in ${dir}`);
                    generateTypescriptDocs([section], {
                        packagePrefix: '@vendure',
                        repoRoot,
                        outputRoot,
                        isWatchMode: true,
                    });
                }
            });
        });
    });
}
