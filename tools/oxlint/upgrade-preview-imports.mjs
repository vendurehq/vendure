/**
 * The import rules of the upgrade previews of `@vendure/core`, which the CLI bundles at build time
 * (`packages/cli/build.cts`) and runs against a v3 database, with the TypeORM and the database
 * driver of the project. The previews are the module `UPGRADE_PREVIEW_ENTRY` and every module it
 * imports. Those modules may import:
 *
 * - only types from `typeorm`: the bundle has no TypeORM of its own;
 * - no package but `@vendure/common` and the Node.js built-ins;
 * - nothing from `entity/`, `service/` or `config/` of core, which register entities or need
 *   NestJS, except the files of `ALLOWED_FILES`.
 *
 * Type-only imports are not followed: the compiler removes them. The lint rule
 * `vendure/upgrade-preview-imports` (in plugin.mjs) reports a forbidden import in a module of the
 * previews, and the bundle step of the CLI refuses one too.
 */
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const coreSrc = path.join(repoRoot, 'packages/core/src');

export const UPGRADE_PREVIEW_ENTRY = path.join(coreSrc, 'migration-utils/upgrade-previews.ts');

const FORBIDDEN_DIRECTORIES = ['entity', 'service', 'config'].map(dir => path.join(coreSrc, dir) + path.sep);

/** Files in a forbidden directory which import nothing of it, so the previews may import them. */
const ALLOWED_FILES = [path.join(coreSrc, 'service/helpers/utils/stock-lock-order.ts')];

const ALLOWED_PACKAGES = ['@vendure/common'];

/**
 * Why a module of the previews may not import `source`, or `undefined` when it may. `resolved` is
 * the file of a relative import.
 */
export function forbiddenImportReason(source, resolved) {
    if (source.startsWith('.')) {
        if (
            resolved &&
            FORBIDDEN_DIRECTORIES.some(dir => resolved.startsWith(dir)) &&
            !ALLOWED_FILES.includes(resolved)
        ) {
            return (
                `The upgrade previews cannot import ${path.relative(coreSrc, resolved)}: the CLI bundles them, ` +
                'without the entities, services and config of core. Move what they need out of entity/, service/ ' +
                'or config/, or import only its types with `import type`.'
            );
        }
        return undefined;
    }
    if (source === 'typeorm' || source.startsWith('typeorm/')) {
        return (
            `The upgrade previews can import only types from "${source}" (\`import type\`): the CLI bundles ` +
            "them and gives them the project's TypeORM through the QueryRunner."
        );
    }
    const isBuiltin = source.startsWith('node:') || builtinModules.includes(source.split('/')[0]);
    if (isBuiltin || ALLOWED_PACKAGES.some(name => source === name || source.startsWith(`${name}/`))) {
        return undefined;
    }
    return `The upgrade previews cannot import "${source}": the CLI bundles them with no package but @vendure/common.`;
}

/** The file a relative import of `fromFile` refers to, or `undefined`. */
export function resolveRelativeImport(fromFile, source) {
    const base = path.resolve(path.dirname(fromFile), source);
    return [`${base}.ts`, path.join(base, 'index.ts'), base].find(
        file => fs.existsSync(file) && fs.statSync(file).isFile(),
    );
}

// `import x from 'y'`, `export { x } from 'y'`, `import('y')` and the side-effect import `import 'y'`
const importPattern =
    /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[\n;])\s*import\s+['"]([^'"]+)['"]/g;

/** Whether the names of an import, such as `{ type A, type B }`, are all types. */
function onlyTypes(clause) {
    const names = clause.match(/^\{([\s\S]*)\}$/)?.[1];
    if (!names) {
        return false;
    }
    const list = names
        .split(',')
        .map(name => name.trim())
        .filter(Boolean);
    return list.length > 0 && list.every(name => name.startsWith('type '));
}

let previewModules;

/**
 * The modules of the previews: the entry and the modules it imports, other than through type-only
 * imports, recursively. A forbidden module is not followed: its import is reported instead.
 */
export function getUpgradePreviewModules() {
    if (previewModules) {
        return previewModules;
    }
    previewModules = new Set();
    const queue = [UPGRADE_PREVIEW_ENTRY];
    while (queue.length) {
        const file = queue.pop();
        if (previewModules.has(file)) {
            continue;
        }
        previewModules.add(file);
        const source = fs.readFileSync(file, 'utf-8');
        for (const match of source.matchAll(importPattern)) {
            const [, typeKeyword, clause, fromSource, dynamicSource, sideEffectSource] = match;
            const specifier = fromSource ?? dynamicSource ?? sideEffectSource;
            if (typeKeyword || (clause && onlyTypes(clause.trim())) || !specifier.startsWith('.')) {
                continue;
            }
            const resolved = resolveRelativeImport(file, specifier);
            if (resolved && !forbiddenImportReason(specifier, resolved)) {
                queue.push(resolved);
            }
        }
    }
    return previewModules;
}

/** Whether an import declaration of the AST only imports types. */
function isTypeOnly(node) {
    if (node.importKind === 'type' || node.exportKind === 'type') {
        return true;
    }
    const specifiers = node.specifiers ?? [];
    return specifiers.length > 0 && specifiers.every(s => s.importKind === 'type' || s.exportKind === 'type');
}

export const upgradePreviewImports = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Keep the upgrade previews of core free of the imports which the CLI cannot bundle.',
        },
        schema: false,
    },
    create(context) {
        const filename = path.resolve(context.filename);
        if (!filename.startsWith(coreSrc) || !getUpgradePreviewModules().has(filename)) {
            return {};
        }
        function check(node) {
            const sourceNode = node.source;
            if (sourceNode?.type !== 'Literal' || typeof sourceNode.value !== 'string' || isTypeOnly(node)) {
                return;
            }
            const source = sourceNode.value;
            const resolved = source.startsWith('.') ? resolveRelativeImport(filename, source) : undefined;
            const reason = forbiddenImportReason(source, resolved);
            if (reason) {
                context.report({ node, message: reason });
            }
        }
        return {
            ImportDeclaration: check,
            ExportAllDeclaration: check,
            ExportNamedDeclaration: node => node.source && check(node),
            ImportExpression: check,
        };
    },
};
