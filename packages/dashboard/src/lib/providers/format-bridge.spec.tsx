import { useFormatSettings } from '@vendure-io/ui/components/molecules/format-provider';
import type { Locale } from 'date-fns/locale';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getDayPickerLocaleLoader } from '@/vdb/components/data-input/day-picker-locales.js';

import { FormatBridge } from './format-bridge.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const display = vi.hoisted(() => ({ bcp47Tag: 'en' }));

vi.mock('@/vdb/hooks/use-display-locale.js', () => ({ useDisplayLocale: () => display }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({ useServerConfig: () => undefined }));
vi.mock('@/vdb/components/data-input/day-picker-locales.js', () => ({
    getDayPickerLocaleLoader: vi.fn(),
}));

/** The loads in progress, by tag. A test finishes each one when it needs to. */
const pending = new Map<string, () => Promise<void>>();
let seen: Array<string | undefined> = [];
let root: Root;
let container: HTMLDivElement;

function Probe() {
    const { calendarLocale } = useFormatSettings();
    seen.push(calendarLocale?.code);
    return <span>{calendarLocale?.code ?? 'default'}</span>;
}

function render(bcp47Tag: string) {
    display.bcp47Tag = bcp47Tag;
    act(() =>
        root.render(
            <FormatBridge>
                <Probe />
            </FormatBridge>,
        ),
    );
}

function finishLoad(tag: string) {
    return act(async () => {
        await pending.get(tag)?.();
    });
}

describe('FormatBridge calendar locale', () => {
    beforeEach(() => {
        pending.clear();
        seen = [];
        vi.mocked(getDayPickerLocaleLoader).mockImplementation(tag => {
            if (tag === 'en' || tag === 'ne') {
                return undefined;
            }
            return () => {
                let resolve!: (locale: Locale) => void;
                const load = new Promise<Locale>(r => (resolve = r));
                pending.set(tag, async () => {
                    resolve({ code: tag });
                    await load;
                });
                return load;
            };
        });
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => act(() => root.unmount()));

    it('renders with the default locale first, then passes the loaded one', async () => {
        render('de');
        expect(container.textContent).toBe('default');

        await finishLoad('de');
        expect(container.textContent).toBe('de');
    });

    it('ignores a locale that finishes loading after the language changed again', async () => {
        render('de');
        render('fr');

        await finishLoad('fr');
        await finishLoad('de');
        expect(container.textContent).toBe('fr');
        expect(seen).not.toContain('de');
    });

    it('falls back to the default locale for a language without one', async () => {
        render('de');
        await finishLoad('de');

        render('ne');
        expect(container.textContent).toBe('default');
    });
});
