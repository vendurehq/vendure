import { i18n, type Messages } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { FormatProvider, useFormatSettings } from '@vendure-io/ui/components/molecules/format-provider';
import { MultiSelect } from '@vendure-io/ui/components/molecules/multi-select';
import type { Locale } from 'date-fns/locale';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getDayPickerLocaleLoader } from '@/vdb/components/data-input/day-picker-locales.js';

import { FormatBridge } from './format-bridge.js';
import { useFormatMessages } from './format-messages.js';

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
            <I18nProvider i18n={i18n}>
                <FormatBridge>
                    <Probe />
                </FormatBridge>
            </I18nProvider>,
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
        i18n.loadAndActivate({ locale: 'en', messages: {} });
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

const catalogs = import.meta.glob<{ messages: Messages }>('../../i18n/locales/{de,ar,he,fa}.po');

async function activate(locale: 'de' | 'ar' | 'he' | 'fa') {
    const { messages } = await catalogs[`../../i18n/locales/${locale}.po`]();
    i18n.loadAndActivate({ locale, messages });
}

function placeholders(text: string) {
    return [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

describe('FormatBridge texts', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        i18n.loadAndActivate({ locale: 'en', messages: {} });
    });

    function WithMessages({ children }: { children: React.ReactNode }) {
        return <FormatProvider messages={useFormatMessages()}>{children}</FormatProvider>;
    }

    async function renderMultiSelect(value: string[]) {
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <WithMessages>
                        <MultiSelect
                            items={['Red', 'Blue']}
                            value={value}
                            onValueChange={() => undefined}
                            aria-label="Colours"
                        />
                    </WithMessages>
                </I18nProvider>,
            );
        });
    }

    it('gives the design-system MultiSelect its plain texts in German', async () => {
        await activate('de');
        await renderMultiSelect([]);

        expect(container.querySelector('input')?.getAttribute('placeholder')).toBe('Artikel auswählen');
    });

    it('gives the design-system MultiSelect a German text with its placeholder filled in', async () => {
        await activate('de');
        await renderMultiSelect(['Red']);

        expect(container.querySelector('[aria-label="Red entfernen"]')).not.toBeNull();
    });

    async function readMessages(locale: 'en' | 'de' | 'ar' | 'he' | 'fa') {
        if (locale === 'en') {
            i18n.loadAndActivate({ locale, messages: {} });
        } else {
            await activate(locale);
        }
        let messages: Record<string, Record<string, string>> = {};
        function Harness() {
            messages = useFormatMessages() as typeof messages;
            return null;
        }
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <Harness />
                </I18nProvider>,
            );
        });
        return messages;
    }

    it('passes the design-system placeholders through Lingui unchanged', async () => {
        const english = await readMessages('en');

        expect(english.multiSelect.remove).toBe('Remove {label}');
        expect(english.dataTable.removeFilter).toBe('Remove {column} filter');
        expect(english.tablePagination.range).toBe('{start}–{end} of {total}');
    });

    it('isolates the numeric interval in the Arabic pagination range', async () => {
        const arabic = await readMessages('ar');

        expect(arabic.tablePagination.range).toBe('\u2066{start}–{end}\u2069 من {total}');
    });

    it('isolates the numeric interval in the Hebrew pagination range', async () => {
        const hebrew = await readMessages('he');

        expect(hebrew.tablePagination.range).toBe('\u2066{start}–{end}\u2069 מתוך {total}');
    });

    it('isolates the numeric interval in the Persian pagination range', async () => {
        const persian = await readMessages('fa');

        expect(persian.tablePagination.range).toBe('\u2066{start}–{end}\u2069 از {total}');
    });

    // Tests and extensions find these by the library's English name, so English must not change.
    it('keeps the library English for landmark and chip names', async () => {
        const english = await readMessages('en');

        expect(english.breadcrumb.nav).toBe('breadcrumb');
        expect(english.pagination.nav).toBe('pagination');
        expect(english.combobox.more).toBe('{count} more');
    });

    // The design system fills `{label}`, `{count}` and the like. A translation that lost or
    // renamed one would show the raw placeholder or drop the value.
    it.each(['de', 'ar'] as const)('keeps the design-system placeholders in every %s text', async locale => {
        const english = await readMessages('en');
        const translated = await readMessages(locale);

        for (const [group, texts] of Object.entries(english)) {
            for (const [key, text] of Object.entries(texts)) {
                const result = translated[group][key];
                expect(result, `${group}.${key}`).not.toBe('');
                expect(placeholders(result), `${group}.${key}: ${result}`).toEqual(placeholders(text));
            }
        }
    });
});
