import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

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

/**
 * Copies an email's template into the project and writes a definition that spreads the package's
 * definition. The email is looked up in `@vendure/email` first, then in the plugin packages that
 * declare email templates (see {@link emailTemplateSources}).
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
    const definitionExport = /export const (\w+) = defineEmail\(/.exec(definition)?.[1];
    const templateExport = /export const (\w+) = defineEmailTemplate/.exec(template)?.[1];
    if (!definitionExport || !templateExport) {
        throw new Error(`Could not read the exports of the "${type}" email`);
    }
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
