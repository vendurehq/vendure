import { existsSync, readFileSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * A package that ships email templates to eject: `@vendure/email`, or a plugin package whose
 * package.json declares them in `vendure.emails`:
 *
 * ```json
 * "vendure": { "emails": { "source": "src/emails", "import": "@acme/quotes/emails" } }
 * ```
 *
 * `source` is the folder with one `<type>/template.tsx` and `<type>/definition.ts` per email, and
 * `import` is the module that exports the definitions and everything the templates import.
 */
export interface EmailTemplateSource {
    packageName: string;
    importPath: string;
    dir: string;
}

function builtInSource(): EmailTemplateSource {
    // lib/cli when built, src/cli when run from source
    const root = path.join(__dirname, '../..');
    if (!existsSync(path.join(root, 'src/emails'))) {
        throw new Error('Could not find the @vendure/email template sources (src/emails)');
    }
    return {
        packageName: '@vendure/email',
        importPath: '@vendure/email',
        dir: path.join(root, 'src/emails'),
    };
}

function readJson(file: string): any {
    try {
        return JSON.parse(readFileSync(file, 'utf-8'));
    } catch {
        return undefined;
    }
}

/** The package.json of an installed package, looked up in the node_modules folders above `cwd`. */
function findPackageJson(name: string, cwd: string): string | undefined {
    for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
        const file = path.join(dir, 'node_modules', name, 'package.json');
        if (existsSync(file)) {
            return file;
        }
        if (path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

/**
 * The packages to eject templates from: `@vendure/email`, then each dependency of the project that
 * declares `vendure.emails` in its package.json.
 */
export function emailTemplateSources(cwd: string): EmailTemplateSource[] {
    const sources = [builtInSource()];
    const project = readJson(path.join(cwd, 'package.json')) ?? {};
    const names = Object.keys({ ...project.dependencies, ...project.devDependencies });
    for (const name of names) {
        if (name === '@vendure/email') {
            continue;
        }
        const file = findPackageJson(name, cwd);
        const declared = file ? readJson(file)?.vendure?.emails : undefined;
        if (typeof declared?.source === 'string' && typeof declared?.import === 'string') {
            sources.push({
                packageName: name,
                importPath: declared.import,
                dir: path.join(path.dirname(file as string), declared.source),
            });
        }
    }
    return sources;
}

async function listTypes(source: EmailTemplateSource): Promise<string[]> {
    const entries = await fs.readdir(source.dir, { withFileTypes: true }).catch(() => []);
    return entries
        .filter(e => e.isDirectory() && existsSync(path.join(source.dir, e.name, 'template.tsx')))
        .map(e => e.name);
}

/**
 * Imports of the package's own modules (relative paths) become one import of the package's import
 * path, which exports them. Other imports, such as `@vendure/email`, stay as they are.
 */
function rewriteRelativeImports(template: string, importPath: string): string {
    const names = new Set<string>();
    const body = template.replace(
        /import\s*(type\s+)?\{([^}]*)\}\s*from\s*'\.{1,2}\/[^']+';\n?/g,
        (_m, typeOnly: string | undefined, list: string) => {
            list.split(',')
                .map(n => n.trim())
                .filter(Boolean)
                .forEach(n => names.add(typeOnly && !n.startsWith('type ') ? `type ${n}` : n));
            return '';
        },
    );
    if (!names.size) {
        return body;
    }
    const sorted = [...names].sort((a, b) => a.replace(/^type /, '').localeCompare(b.replace(/^type /, '')));
    return `import { ${sorted.join(', ')} } from '${importPath}';\n` + body.replace(/^\n+/, '\n');
}

/** The names under which the email's definition and template are exported. */
interface EmailExports {
    definitionExport: string;
    templateExport: string;
}

function isEmailDefinition(value: unknown, type: string): value is { type: string; template: object } {
    return (
        !!value &&
        typeof value === 'object' &&
        (value as { type?: unknown }).type === type &&
        !!(value as { template?: unknown }).template &&
        typeof (value as { template?: unknown }).template === 'object'
    );
}

/**
 * The file of the module that `importPath` names, resolved from the project like Node.js does for
 * an `import`: through the `exports` of the package's package.json, or its `main`.
 */
function resolveImportPath(importPath: string, cwd: string): string {
    const parts = importPath.split('/');
    const packageName = importPath.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    const subpath = `.${importPath.slice(packageName.length)}`;
    const packageJsonFile = findPackageJson(packageName, cwd);
    if (!packageJsonFile) {
        throw new Error(`${packageName} is not installed`);
    }
    const packageDir = path.dirname(packageJsonFile);
    const packageJson = readJson(packageJsonFile) ?? {};
    // The conditions that apply to an import() in Node.js, in the order of the object, as Node.js
    // reads them. `require` is a last resort: the module is loaded with import(), which also loads
    // CommonJS.
    const pick = (target: unknown, conditions: string[]): string | undefined => {
        if (typeof target === 'string') {
            return target;
        }
        if (Array.isArray(target)) {
            return target.map(t => pick(t, conditions)).find(Boolean);
        }
        if (target && typeof target === 'object') {
            for (const [condition, value] of Object.entries(target)) {
                const found = conditions.includes(condition) ? pick(value, conditions) : undefined;
                if (found) {
                    return found;
                }
            }
        }
        return undefined;
    };
    const exportsField = packageJson.exports;
    if (exportsField !== undefined) {
        const entries: Record<string, unknown> =
            typeof exportsField === 'string' ||
            Array.isArray(exportsField) ||
            Object.keys(exportsField).some(key => !key.startsWith('.'))
                ? { '.': exportsField }
                : exportsField;
        // An exact entry, or a pattern such as "./*", whose "*" is replaced by the rest of the path.
        let entry = entries[subpath];
        let match = '';
        if (entry === undefined) {
            const pattern = Object.keys(entries)
                .filter(key => {
                    const [prefix, suffix = ''] = key.split('*');
                    return (
                        key.includes('*') &&
                        subpath.startsWith(prefix) &&
                        subpath.endsWith(suffix) &&
                        subpath.length >= prefix.length + suffix.length
                    );
                })
                .sort((a, b) => b.indexOf('*') - a.indexOf('*'))[0];
            if (pattern) {
                const [prefix, suffix = ''] = pattern.split('*');
                entry = entries[pattern];
                match = subpath.slice(prefix.length, subpath.length - suffix.length);
            }
        }
        const target =
            pick(entry, ['node', 'import', 'default']) ??
            pick(entry, ['node', 'import', 'require', 'default']);
        if (!target) {
            throw new Error(`the "exports" of ${packageJsonFile} have no entry for "${subpath}"`);
        }
        return path.join(packageDir, target.split('*').join(match));
    }
    const base = subpath === '.' ? (packageJson.main ?? 'index.js') : subpath;
    for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
        const file = path.join(packageDir, candidate);
        if (existsSync(file) && !statSync(file).isDirectory()) {
            return file;
        }
    }
    throw new Error(`no file for "${subpath}" in ${packageDir}`);
}

/** The module that exports the emails of the source, loaded as the server would load it. */
async function loadEmailsModule(source: EmailTemplateSource, cwd: string): Promise<Record<string, unknown>> {
    let file: string;
    if (source.importPath === '@vendure/email') {
        // lib/emails/index.js when built, src/emails/index.ts when run from source
        const dir = path.join(__dirname, '../emails');
        file = ['index.js', 'index.ts'].map(name => path.join(dir, name)).find(f => existsSync(f)) ?? dir;
    } else {
        file = resolveImportPath(source.importPath, cwd);
    }
    return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
}

/**
 * The names of the email's exports, read from the module that the package exports its emails from:
 * the export whose value is the definition of the email type, and the export whose value is its
 * template. This works however the definition and template are built, for example with a helper
 * function of the package.
 */
async function exportsFromModule(
    source: EmailTemplateSource,
    type: string,
    cwd: string,
): Promise<Partial<EmailExports>> {
    const emailsModule = await loadEmailsModule(source, cwd);
    const entries = Object.entries(emailsModule);
    const definition = entries.find(([, value]) => isEmailDefinition(value, type));
    if (!definition) {
        return {};
    }
    const template = (definition[1] as { template: object }).template;
    return {
        definitionExport: definition[0],
        templateExport: entries.find(([, value]) => value === template)?.[0],
    };
}

/**
 * The names of the exported declarations of a source file (`export const`, `function`, `class`,
 * `enum` and `export { }`). `export default` has no name, so it is not one of them.
 */
function exportedNames(source: string): string[] {
    const names = new Set<string>();
    const declaration =
        /^export\s+(?:declare\s+)?(?:(?:async\s+)?function\*?|(?:abstract\s+)?class|(?:const\s+)?enum|const|let|var)\s+(\w+)/gm;
    for (const match of source.matchAll(declaration)) {
        names.add(match[1]);
    }
    for (const match of source.matchAll(/^export\s*\{([^}]*)\}(?!\s*from)/gm)) {
        for (const entry of match[1].split(',')) {
            const name = entry
                .trim()
                .split(/\s+as\s+/)
                .pop();
            if (name && !name.startsWith('type ')) {
                names.add(name);
            }
        }
    }
    return [...names];
}

/**
 * The names of the email's exports, read from the source files when the module can not be loaded,
 * e.g. in a package that is not built. The definition is the only export of `definition.ts`, or the
 * one whose declaration names the email type. The template is the export of `template.tsx` that
 * `definition.ts` imports, or its only export.
 */
function exportsFromSource(type: string, definition: string, template: string): Partial<EmailExports> {
    const declarations = definition.split(/^(?=export\s)/m);
    const definitionNames = exportedNames(definition);
    const definitionExport =
        definitionNames.length === 1
            ? definitionNames[0]
            : definitionNames.find(name =>
                  declarations.some(
                      declaration =>
                          exportedNames(declaration).includes(name) &&
                          (declaration.includes(`'${type}'`) || declaration.includes(`"${type}"`)),
                  ),
              );
    const templateNames = exportedNames(template);
    const imported = /import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"]\.\/template['"]/.exec(definition)?.[1];
    const importedNames = (imported ?? '').split(',').map(entry => entry.trim().split(/\s+as\s+/)[0]);
    const templateExport =
        templateNames.find(name => importedNames.includes(name)) ??
        (templateNames.length === 1 ? templateNames[0] : undefined);
    return { definitionExport, templateExport };
}

async function findEmailExports(
    source: EmailTemplateSource,
    type: string,
    sourceDir: string,
    cwd: string,
    files: { definition: string; template: string },
): Promise<EmailExports> {
    let fromModule: Partial<EmailExports> = {};
    let loadError: string | undefined;
    try {
        fromModule = await exportsFromModule(source, type, cwd);
    } catch (error) {
        loadError = error instanceof Error ? error.message : String(error);
    }
    const fromSource = exportsFromSource(type, files.definition, files.template);
    const definitionExport = fromModule.definitionExport ?? fromSource.definitionExport;
    // The ejected definition imports the template from the copied template.tsx, so the name must be
    // one that the file declares.
    const templateNames = exportedNames(files.template);
    const templateExport = [fromModule.templateExport, fromSource.templateExport].find(
        name => name && templateNames.includes(name),
    );
    if (definitionExport && templateExport) {
        return { definitionExport, templateExport };
    }
    const reasons = [
        loadError
            ? `${source.importPath} could not be loaded (${loadError})`
            : `${source.importPath} does not export ${
                  fromModule.definitionExport ? 'the template of' : 'a definition of'
              } the "${type}" email`,
    ];
    if (!definitionExport) {
        reasons.push(
            `${path.join(sourceDir, 'definition.ts')} does not have exactly one export, or one that names ` +
                `the type '${type}'`,
        );
    }
    if (!templateExport) {
        reasons.push(
            `${path.join(sourceDir, 'template.tsx')} does not have exactly one export, or one that ` +
                'definition.ts imports from "./template"',
        );
    }
    throw new Error(
        `Could not find the exports of the "${type}" email of ${source.packageName}: ${reasons.join('; ')}. ` +
            `Export the definition and the template from ${source.importPath}.`,
    );
}

/**
 * Copies an email's template into the project and writes a definition that spreads the package's
 * definition. The email is looked up in `@vendure/email` first, then in the plugin packages that
 * declare email templates (see {@link emailTemplateSources}). The names of the definition and the
 * template are read from the package's emails module, so that emails built with a helper function
 * can be ejected too.
 */
export async function ejectTemplate(type: string, dir: string, force: boolean, cwd = process.cwd()) {
    const sources = emailTemplateSources(cwd);
    let source: EmailTemplateSource | undefined;
    for (const candidate of sources) {
        if (existsSync(path.join(candidate.dir, type, 'template.tsx'))) {
            source = candidate;
            break;
        }
    }
    if (!source) {
        const available = await Promise.all(
            sources.map(async s => `${s.packageName}: ${(await listTypes(s)).join(', ')}`),
        );
        throw new Error(`No email "${type}" to eject. Available: ${available.join('; ')}`);
    }
    const sourceDir = path.join(source.dir, type);
    const template = await fs.readFile(path.join(sourceDir, 'template.tsx'), 'utf-8');
    const definition = await fs.readFile(path.join(sourceDir, 'definition.ts'), 'utf-8');
    const { definitionExport, templateExport } = await findEmailExports(source, type, sourceDir, cwd, {
        definition,
        template,
    });
    const ejectedTemplate =
        `// Ejected from ${source.packageName}. Edit freely: this file is now owned by the project.\n` +
        rewriteRelativeImports(template, source.importPath);
    const definitionImports =
        source.importPath === '@vendure/email'
            ? [`import { defineEmail, ${definitionExport} as packageDefault } from '@vendure/email';`]
            : [
                  `import { defineEmail } from '@vendure/email';`,
                  `import { ${definitionExport} as packageDefault } from '${source.importPath}';`,
              ];
    const ejectedDefinition = [
        ...definitionImports,
        '',
        `import { ${templateExport} } from './template';`,
        '',
        '/*',
        ' * Spreading the package default keeps its event, filter, data, recipient, sample and order page',
        ' * logic, so fixes to those still reach this project. Override any of them here.',
        ' *',
        " * It also keeps the package default's `extensionPoints`, the places where email extensions add",
        ' * rows. The template must still render each of them (`vendure email check` reports one that it',
        ' * does not): keep the components that do, such as <EmailExtensionRows /> and OrderSummary.',
        ' */',
        `export const ${definitionExport} = defineEmail({`,
        '    ...packageDefault,',
        `    template: ${templateExport},`,
        '});',
        '',
    ].join('\n');
    const targetDir = path.resolve(cwd, dir, type);
    const files = [path.join(targetDir, 'template.tsx'), path.join(targetDir, 'definition.ts')];
    if (!force && files.some(f => existsSync(f))) {
        throw new Error(`${targetDir} already contains an ejected email. Use --force to overwrite it.`);
    }
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(files[0], ejectedTemplate);
    await fs.writeFile(files[1], ejectedDefinition);
    const relative = path.relative(path.resolve(cwd, 'src'), path.join(targetDir, 'definition'));
    return {
        type,
        source: source.packageName,
        files: files.map(f => path.relative(cwd, f)),
        definitionExport,
        importPath: `./${relative.split(path.sep).join('/')}`,
    };
}
