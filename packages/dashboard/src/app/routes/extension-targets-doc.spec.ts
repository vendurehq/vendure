import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A `pageId` is public API: extensions target it. The extension-targets guide lists every page,
 * so a page added without a line there fails here.
 */

const ROUTES_DIR = path.join(import.meta.dirname, '_authenticated');
const GUIDE = path.join(
    import.meta.dirname,
    '../../../../../docs/docs/guides/extending-the-dashboard/customizing-pages/extension-targets.mdx',
);

// A `pageId` literal in a prop or an option (`pageId="x"`, `pageId: 'x'`), a `const pageId = 'x'`
// and a `*_PAGE_ID = 'x'` constant of a route's hook
const PAGE_ID_PATTERNS = [
    /pageId\s*[:=]\s*\{?\s*['"]([a-z0-9-]+)['"]/g,
    /\bconst pageId\b[^=\n]*=\s*['"]([a-z0-9-]+)['"]/g,
    /_PAGE_ID\s*=\s*['"]([a-z0-9-]+)['"]/g,
];

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            return sourceFiles(file);
        }
        return /\.tsx?$/.test(entry.name) && !/\.(spec|spec-d)\./.test(entry.name) ? [file] : [];
    });
}

function routePageIds(): string[] {
    const ids = new Set<string>();
    for (const file of sourceFiles(ROUTES_DIR)) {
        const source = fs.readFileSync(file, 'utf8');
        for (const pattern of PAGE_ID_PATTERNS) {
            for (const match of source.matchAll(pattern)) {
                ids.add(match[1]);
            }
        }
    }
    return [...ids].sort();
}

describe('extension targets guide', () => {
    it('finds the page ids of the routes', () => {
        expect(routePageIds().length).toBeGreaterThan(50);
    });

    it('lists every pageId of the routes', () => {
        const guide = fs.readFileSync(GUIDE, 'utf8');
        const missing = routePageIds().filter(id => !guide.includes(`\`${id}\``));
        expect(missing, 'pageIds missing from extension-targets.mdx').toEqual([]);
    });
});
