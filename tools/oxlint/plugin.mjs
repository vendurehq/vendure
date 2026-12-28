/**
 * Local oxlint rules of this repository. `.oxlintrc.json` loads this file as a JS plugin.
 *
 * - `module-boundaries`: the import rules between the packages, from the `nx.tags` of each
 *   package.json. See `.oxlintrc.boundaries.json` for the constraints.
 * - `upgrade-preview-imports`: the imports of the upgrade previews of core, which the CLI bundles.
 *   See `upgrade-preview-imports.mjs`.
 * - `restricted-syntax`: the ESLint `no-restricted-syntax` rule, which oxlint does not have.
 *   The other `*-syntax` rules are copies of it. A copy has its own options, so that an override
 *   for some files can add selectors without removing the selectors of another override.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { upgradePreviewImports } from './upgrade-preview-imports.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const projectFolders = ['packages', 'tools'];

/** @type {Array<{ name: string, root: string, tags: string[] }> | undefined} */
let projects;

/**
 * Returns the projects of the workspace: each folder in `packages` and `tools` that has a
 * package.json. Nx finds these projects through the workspaces of the root package.json.
 */
function getProjects() {
    if (!projects) {
        projects = [];
        for (const folder of projectFolders) {
            for (const entry of fs.readdirSync(path.join(repoRoot, folder), { withFileTypes: true })) {
                const packageJsonPath = path.join(repoRoot, folder, entry.name, 'package.json');
                if (entry.isDirectory() && fs.existsSync(packageJsonPath)) {
                    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
                    projects.push({
                        name: packageJson.name,
                        root: path.join(repoRoot, folder, entry.name) + path.sep,
                        tags: packageJson.nx?.tags ?? [],
                    });
                }
            }
        }
    }
    return projects;
}

function findProjectOfFile(filePath) {
    return getProjects().find(project => filePath.startsWith(project.root));
}

function findProjectOfImport(source) {
    return getProjects().find(project => source === project.name || source.startsWith(`${project.name}/`));
}

/**
 * Returns the reason why the source project cannot import the target project, or undefined
 * when it can. A source project with no matching constraint cannot import any project.
 */
function getConstraintError(sourceProject, targetProject, depConstraints) {
    const constraints = depConstraints.filter(constraint =>
        sourceProject.tags.includes(constraint.sourceTag),
    );
    if (!constraints.length) {
        return `"${sourceProject.name}" has no tag with a dependency constraint, so it cannot import other projects.`;
    }
    for (const constraint of constraints) {
        const allowed = constraint.onlyDependOnLibsWithTags;
        if (!allowed.includes('*') && !allowed.some(tag => targetProject.tags.includes(tag))) {
            return `A project tagged "${constraint.sourceTag}" can only import projects tagged ${allowed
                .map(tag => `"${tag}"`)
                .join(', ')}.`;
        }
    }
    return undefined;
}

const moduleBoundaries = {
    meta: {
        type: 'problem',
        docs: { description: 'Enforce the dependency constraints between the projects of the workspace.' },
        schema: false,
    },
    create(context) {
        const { allow = [], depConstraints = [] } = context.options[0] ?? {};
        const allowPatterns = allow.map(pattern => new RegExp(pattern));
        const sourceProject = findProjectOfFile(path.resolve(context.filename));
        if (!sourceProject) {
            return {};
        }
        function check(node, sourceNode) {
            if (sourceNode?.type !== 'Literal' || typeof sourceNode.value !== 'string') {
                return;
            }
            const source = sourceNode.value;
            if (allowPatterns.some(pattern => pattern.test(source))) {
                return;
            }
            if (source.startsWith('.')) {
                const resolved = path.resolve(path.dirname(path.resolve(context.filename)), source);
                const targetProject = findProjectOfFile(resolved);
                if (targetProject && targetProject !== sourceProject) {
                    context.report({
                        node,
                        message: `Import "${targetProject.name}" by its package name, not by a relative path.`,
                    });
                }
                return;
            }
            const targetProject = findProjectOfImport(source);
            if (!targetProject) {
                return;
            }
            if (targetProject === sourceProject) {
                context.report({
                    node,
                    message: `Use a relative import for files of the same project ("${sourceProject.name}").`,
                });
                return;
            }
            const error = getConstraintError(sourceProject, targetProject, depConstraints);
            if (error) {
                context.report({ node, message: error });
            }
        }
        return {
            ImportDeclaration: node => check(node, node.source),
            ExportAllDeclaration: node => check(node, node.source),
            ExportNamedDeclaration: node => check(node, node.source),
            ImportExpression: node => check(node, node.source),
        };
    },
};

const restrictedSyntax = {
    meta: {
        type: 'suggestion',
        docs: { description: 'Disallow the syntax that the selectors of the options match.' },
        schema: false,
    },
    create(context) {
        const visitor = {};
        for (const { selector, message } of context.options) {
            const previous = visitor[selector];
            visitor[selector] = node => {
                previous?.(node);
                context.report({ node, message });
            };
        }
        return visitor;
    },
};

export default {
    meta: { name: 'vendure' },
    rules: {
        'module-boundaries': moduleBoundaries,
        'upgrade-preview-imports': upgradePreviewImports,
        'restricted-syntax': restrictedSyntax,
        'status-marker-syntax': restrictedSyntax,
        'design-primitives-syntax': restrictedSyntax,
        'native-title-syntax': restrictedSyntax,
        'raw-button-syntax': restrictedSyntax,
        'avatar-radius-syntax': restrictedSyntax,
        'button-repaint-syntax': restrictedSyntax,
        'search-picker-syntax': restrictedSyntax,
        'dialog-width-syntax': restrictedSyntax,
        'count-badge-syntax': restrictedSyntax,
    },
};
