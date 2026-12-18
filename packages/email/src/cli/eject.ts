import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

function packageRoot() {
    // lib/cli when built, src/cli when run from source
    const root = path.join(__dirname, '../..');
    if (existsSync(path.join(root, 'src/emails'))) {
        return root;
    }
    throw new Error('Could not find the @vendure/email template sources (src/emails)');
}

/**
 * Copies a default email's template into the project and writes a definition that spreads the package
 * default.
 */
export async function ejectTemplate(type: string, dir: string, force: boolean, cwd = process.cwd()) {
    const emailsDir = path.join(packageRoot(), 'src/emails');
    const sourceDir = path.join(emailsDir, type);
    if (!existsSync(path.join(sourceDir, 'template.tsx'))) {
        const entries = await fs.readdir(emailsDir, { withFileTypes: true });
        const types = entries.filter(e => e.isDirectory()).map(e => e.name);
        throw new Error(`No default email "${type}". Available: ${types.join(', ')}`);
    }
    const template = await fs.readFile(path.join(sourceDir, 'template.tsx'), 'utf-8');
    const definition = await fs.readFile(path.join(sourceDir, 'definition.ts'), 'utf-8');
    const definitionExport = /export const (\w+) = defineEmail\(/.exec(definition)?.[1];
    const templateExport = /export const (\w+) = defineEmailTemplate/.exec(template)?.[1];
    if (!definitionExport || !templateExport) {
        throw new Error(`Could not read the exports of the "${type}" email`);
    }
    // Imports of the package internals ('../../components/...') become one import of '@vendure/email'.
    const names = new Set<string>();
    const body = template.replace(
        /import\s*\{([^}]*)\}\s*from\s*'\.\.\/\.\.\/[^']+';\n?/g,
        (_m, list: string) => {
            list.split(',')
                .map(n => n.trim())
                .filter(Boolean)
                .forEach(n => names.add(n));
            return '';
        },
    );
    const header =
        `// Ejected from @vendure/email. Edit freely: this file is now owned by the project.\n` +
        `import { ${[...names].sort((a, b) => a.localeCompare(b)).join(', ')} } from '@vendure/email';\n`;
    const ejectedTemplate = header + body.replace(/^\n+/, '\n');
    const ejectedDefinition = [
        `import { defineEmail, ${definitionExport} as packageDefault } from '@vendure/email';`,
        '',
        `import { ${templateExport} } from './template';`,
        '',
        '/*',
        ' * Spreading the package default keeps its event, filter, data, recipient, sample and order page',
        ' * logic, so fixes to those still reach this project. Override any of them here.',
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
        files: files.map(f => path.relative(cwd, f)),
        definitionExport,
        importPath: `./${relative.split(path.sep).join('/')}`,
    };
}
