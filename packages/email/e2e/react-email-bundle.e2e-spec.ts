import { render } from '@react-email/render';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createElement as h } from 'react';
import { describe, expect, it } from 'vitest';

import * as source from '../src/components/react-email';

// The published package contains a bundle of the React Email components in place of the
// compiled `src/components/react-email.ts` (see `bundle-react-email.mjs`). The other tests import
// the source, so these tests check the bundle. The e2e target builds the package first.
describe('the bundle of the React Email components', () => {
    const nodeRequire = createRequire(__filename);
    const bundlePath = path.join(__dirname, '../lib/components/react-email.js');

    /** A document with every component. The e2e specs are `.ts` files, so it has no JSX. */
    function document(c: typeof source) {
        return h(
            c.Html,
            { lang: 'de' },
            h(c.Head, null, h('title', null, 'Title')),
            h(c.Preview, { useTitleTag: false, children: 'Preview' }),
            h(
                c.Body,
                { lang: 'de', style: { margin: 0, padding: '32px 12px' } },
                h(
                    c.Container,
                    { style: { maxWidth: '600px' } },
                    h(
                        c.Section,
                        { style: { padding: '8px 32px' } },
                        h(c.Heading, { as: 'h2', style: { margin: '24px 0 12px' } }, 'Heading'),
                        h(c.Text, { style: { margin: 0 } }, 'Text'),
                        h(
                            c.Row,
                            null,
                            h(
                                c.Column,
                                { style: { width: '64px' } },
                                h(c.Img, { src: 'https://shop.test/image.png', alt: 'Image', width: 64 }),
                            ),
                            h(c.Column, null, h(c.Link, { href: 'https://shop.test' }, 'Link')),
                        ),
                        h(c.Hr),
                        h(c.Button, { href: 'https://shop.test', style: { padding: '12px 20px' } }, 'Button'),
                    ),
                ),
            ),
        );
    }

    it('has the same exports as the source module', () => {
        const bundle = nodeRequire(bundlePath) as typeof source;
        expect(Object.keys(bundle).sort()).toEqual(Object.keys(source).sort());
    });

    it('renders the same HTML as the source module', async () => {
        const bundle = nodeRequire(bundlePath) as typeof source;
        const html = await render(document(bundle));
        expect(html).toContain('Button');
        expect(html).toBe(await render(document(source)));
    });

    it('loads no package other than React', () => {
        // In a new process, so that the modules the tests loaded do not count.
        const script = `
            require(${JSON.stringify(bundlePath)});
            const packages = Object.keys(require.cache)
                .map(file => /[\\\\/]node_modules[\\\\/]((?:@[^\\\\/]+[\\\\/])?[^\\\\/]+)/.exec(file)?.[1])
                .filter(Boolean);
            console.log(JSON.stringify([...new Set(packages)].sort()));
        `;
        const output = execFileSync(process.execPath, ['-e', script], { encoding: 'utf-8' });
        expect(JSON.parse(output)).toEqual(['react']);
    });
});
