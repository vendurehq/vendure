import { lingui } from '@lingui/vite-plugin';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build, type Rolldown } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { untranslatedMessagesPlugin } from '../vite-plugin-untranslated-messages.js';

// OSS-1813: compiled catalogs hold the source text for an untranslated message, so the loader needs
// the list of untranslated ids to keep it apart from a translation that equals the source text.
describe('untranslatedMessagesPlugin', () => {
    const dashboardRoot = join(__dirname, '..', '..');
    let root: string;

    beforeEach(async () => {
        // Inside the repo, so that the imports of the lingui config resolve
        const tempRoot = join(__dirname, '__temp');
        await mkdir(tempRoot, { recursive: true });
        root = await mkdtemp(join(tempRoot, 'untranslated-messages-'));
        await mkdir(join(root, 'src/i18n/locales'), { recursive: true });
        await copyFile(join(dashboardRoot, 'lingui.config.js'), join(root, 'lingui.config.js'));
        vi.stubEnv('LINGUI_CONFIG', join(root, 'lingui.config.js'));
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await rm(root, { recursive: true, force: true });
    });

    const entry = (id: string, translation: string) =>
        `#. js-lingui-explicit-id\nmsgid "${id}"\nmsgstr "${translation}"\n`;

    async function loadCatalog(locale: string) {
        const result = await build({
            configFile: false,
            logLevel: 'silent',
            root,
            plugins: [lingui(), untranslatedMessagesPlugin({ packageRoot: root })],
            build: {
                write: false,
                minify: false,
                lib: {
                    entry: join(root, `src/i18n/locales/${locale}.po`),
                    formats: ['es'],
                    fileName: 'out',
                },
            },
        });
        const { output } = (Array.isArray(result) ? result[0] : result) as Rolldown.RolldownOutput;
        return import(`data:text/javascript,${encodeURIComponent(output[0].code)}`);
    }

    it('exports the ids without a translation next to the messages', { timeout: 60_000 }, async () => {
        const header = 'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=utf-8\\n"\n';
        await writeFile(
            join(root, 'src/i18n/locales/en.po'),
            [header, entry('name', 'Name'), entry('close', 'Close')].join('\n'),
        );
        await writeFile(
            join(root, 'src/i18n/locales/de.po'),
            [header, entry('name', 'Name'), entry('close', '')].join('\n'),
        );

        const de = await loadCatalog('de');
        expect(de.messages).toEqual({ name: ['Name'], close: ['Close'] });
        expect(de.untranslated).toEqual(['close']);

        const en = await loadCatalog('en');
        expect(en.untranslated).toEqual([]);
    });
});
