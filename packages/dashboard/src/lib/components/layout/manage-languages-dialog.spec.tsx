import { type I18n, type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ManageLanguagesDialog } from './manage-languages-dialog.js';

const query = vi.hoisted(() => vi.fn());
const mutate = vi.hoisted(() => vi.fn());
/**
 * The loading tests leave out the language fields. The label tests render the real fields, in a
 * Market or in the global scope.
 */
const mocks = vi.hoisted(() => {
    const names: Record<string, string> = { de: 'German', en: 'English', fr: 'French' };
    // One array for each list of codes, as useMemo would keep it
    const sorted = new Map<string, Array<{ code: string; label: string }>>();
    return {
        realFields: false,
        global: false,
        /** Replaces the Market scope of a test when set */
        scope: undefined as unknown,
        /** Permissions the administrator lacks */
        missing: new Set<string>(),
        sortLanguages(codes?: string[] | null) {
            const key = (codes ?? []).join();
            if (!sorted.has(key)) {
                const languages = (codes ?? []).map(code => ({ code, label: names[code] ?? code }));
                sorted.set(
                    key,
                    languages.sort((a, b) => a.label.localeCompare(b.label)),
                );
            }
            return sorted.get(key)!;
        },
    };
});
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate } }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: (permissions: string[]) => !permissions.some(p => mocks.missing.has(p)),
    }),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => {
    const market = {
        id: '1',
        code: 'default',
        availableLanguageCodes: ['en', 'de'],
        defaultLanguageCode: 'de',
    };
    const inMarket = { scope: { kind: 'STORE', storeId: '1' }, market, refresh: () => {} };
    const inGlobal = { scope: { kind: 'GLOBAL' }, market: undefined, refresh: () => {} };
    return { useScope: () => (mocks.global ? inGlobal : (mocks.scope ?? inMarket)) };
});
vi.mock('@/vdb/hooks/use-sorted-languages.js', () => ({
    useSortedLanguages: (codes?: string[] | null) => (mocks.realFields ? mocks.sortLanguages(codes) : []),
}));
vi.mock('@/vdb/components/shared/store-code-label.js', () => ({ StoreCodeLabel: () => null }));
vi.mock('@/vdb/components/shared/language-selector.js', async importOriginal => {
    const actual = await importOriginal<typeof import('@/vdb/components/shared/language-selector.js')>();
    return {
        LanguageSelector: (props: any) => (mocks.realFields ? <actual.LanguageSelector {...props} /> : null),
    };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has neither; Base UI uses both when it opens a list.
if (!(window as any).PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
}
Element.prototype.scrollIntoView ??= () => {};

// The real catalog, so the test reads the translations that users see
const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/de.po', { eager: true });

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const noLanguages = 'No global languages configured';
const failed = 'Failed to load global settings';
const text = () => document.body.textContent;
const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
/**
 * Waits until the dialog shows the text. A fixed wait is not enough on a busy machine: the query's
 * rejection and the renders after it can take longer than one tick.
 */
const waitForText = (expected: string) =>
    vi.waitFor(
        async () => {
            await settle();
            expect(text()).toContain(expected);
        },
        { timeout: 5_000, interval: 20 },
    );

// OSS-1799
describe('ManageLanguagesDialog global settings', () => {
    let root: Root;

    beforeEach(() => {
        query.mockReset();
        root = createRoot(document.body.appendChild(document.createElement('div')));
    });

    afterEach(() => {
        act(() => root.unmount());
        document.body.innerHTML = '';
    });

    async function open() {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        act(() =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <ManageLanguagesDialog open onClose={vi.fn()} />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await settle();
    }

    it('does not say that no languages are configured while the settings load', async () => {
        query.mockReturnValue(new Promise(() => {}));
        await open();

        expect(text()).toContain('Loading global settings...');
        expect(text()).not.toContain(noLanguages);
    });

    it('loads the settings with "Try again" after a failure', async () => {
        query.mockRejectedValueOnce(new Error('Failed'));
        await open();

        await waitForText(failed);
        expect(text()).not.toContain(noLanguages);

        let answer: (value: unknown) => void = () => {};
        query.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
        const tryAgain = Array.from(document.querySelectorAll('button')).find(
            button => button.textContent === 'Try again',
        );
        expect(tryAgain).toBeDefined();
        act(() => tryAgain?.click());
        await waitForText('Loading global settings...');

        await act(async () => answer({ globalSettings: { id: '1', availableLanguages: ['en'] } }));
        await waitForText('Select Available Languages');
        expect(text()).not.toContain(failed);
    });

    it('says that no languages are configured when the settings have none', async () => {
        query.mockResolvedValue({ globalSettings: { id: '1', availableLanguages: [] } });
        await open();

        await waitForText(noLanguages);
    });
});

// OSS-2013
describe('ManageLanguagesDialog field labels', () => {
    let root: Root;

    beforeEach(() => {
        query.mockReset();
        // Both documents ask for the global languages
        query.mockResolvedValue({ globalSettings: { id: '1', availableLanguages: ['de', 'en', 'fr'] } });
        mocks.realFields = true;
        root = createRoot(document.body.appendChild(document.createElement('div')));
    });

    afterEach(() => {
        act(() => root.unmount());
        document.body.innerHTML = '';
        mocks.realFields = false;
        mocks.global = false;
        mocks.missing.clear();
        mutate.mockReset();
    });

    async function open(i18nToUse: I18n = i18n) {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        act(() =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18nToUse}>
                        <ManageLanguagesDialog open onClose={vi.fn()} />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await settle();
    }

    /** The control that the label with exactly this text names. */
    function controlOf(name: string) {
        const labels = Array.from(document.querySelectorAll('label')).filter(
            label => label.textContent === name,
        );
        expect(labels).toHaveLength(1);
        const [label] = labels;
        expect(label.htmlFor).not.toBe('');
        const control = document.getElementById(label.htmlFor);
        expect(control).not.toBeNull();
        expect(Array.from((control as HTMLInputElement).labels ?? [])).toEqual([label]);
        return control as HTMLElement;
    }

    const elementsWithId = (id: string) =>
        Array.from(document.querySelectorAll('[id]')).filter(element => element.id === id);

    /** Opens the list of a search field by typing in it. A click alone does not open it. */
    async function openList(input: HTMLInputElement) {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => input.focus());
        await act(async () => {
            setValue.call(input, 'e');
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
        });
        await settle();
    }

    /** The texts of the elements that aria-labelledby points at. */
    const labelledByTexts = (control: HTMLElement) =>
        (control.getAttribute('aria-labelledby') ?? '')
            .split(' ')
            .filter(Boolean)
            .map(id => document.getElementById(id)?.textContent);

    it('names each field of a Market by its own label', async () => {
        await open();
        await waitForText('Default Language');

        const globalField = controlOf('Select Available Languages');
        const market = controlOf('Available Languages');
        const defaultLanguage = controlOf('Default Language');

        expect(globalField.tagName).toBe('INPUT');
        expect(market.tagName).toBe('INPUT');
        expect(globalField).not.toBe(market);
        expect(defaultLanguage.tagName).toBe('BUTTON');
        expect(defaultLanguage.getAttribute('role')).toBe('combobox');
        // The trigger keeps the selected language
        expect(defaultLanguage.textContent).toContain('German (DE)');

        const ids = [globalField.id, market.id, defaultLanguage.id];
        expect(new Set(ids).size).toBe(3);
        for (const id of ids) {
            expect(elementsWithId(id)).toHaveLength(1);
        }
    });

    it('keeps the names of the search fields while their lists are open', async () => {
        await open();
        await waitForText('Default Language');

        for (const name of ['Select Available Languages', 'Available Languages']) {
            const input = controlOf(name) as HTMLInputElement;
            await openList(input);
            expect(input.getAttribute('aria-expanded')).toBe('true');
            expect(labelledByTexts(input)).toEqual([name]);
            await act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            await settle();
        }
    });

    it('names the Global Languages field when there is no Market', async () => {
        mocks.global = true;
        await open();
        await waitForText('Select Available Languages');

        expect(controlOf('Select Available Languages').tagName).toBe('INPUT');
        expect(text()).not.toContain('Market Languages');
        expect(text()).not.toContain('Default Language');
    });

    it('names the fields by their translated labels', async () => {
        const german = setupI18n({
            locale: 'de',
            messages: { de: catalogs['/src/i18n/locales/de.po'].messages },
        });
        await open(german);
        await waitForText('Standardsprache');

        expect(controlOf('Verfügbare Sprachen auswählen').tagName).toBe('INPUT');
        expect(controlOf('Verfügbare Sprachen').tagName).toBe('INPUT');
        expect(controlOf('Standardsprache').tagName).toBe('BUTTON');
    });
    // A label click must not open, focus or change a field the administrator cannot update
    it.each([
        ['global languages', 'UpdateGlobalSettings', ['Select Available Languages']],
        ['market languages', 'UpdateMarket', ['Available Languages', 'Default Language']],
    ])('keeps the %s locked when their label is clicked', async (_fields, permission, locked) => {
        mocks.missing.add(permission);
        await open();
        await waitForText('Default Language');

        const names = ['Select Available Languages', 'Available Languages', 'Default Language'];
        const values = () =>
            names.map(
                name => controlOf(name).textContent + '|' + (controlOf(name) as HTMLInputElement).value,
            );
        const before = values();
        const save = Array.from(document.querySelectorAll('button')).find(
            button => button.textContent === 'Save Changes',
        );

        for (const name of names) {
            const control = controlOf(name) as HTMLInputElement | HTMLButtonElement;
            expect(control.disabled).toBe(locked.includes(name));
        }

        for (const name of locked) {
            const control = controlOf(name);
            const label = Array.from(document.querySelectorAll('label')).find(l => l.textContent === name)!;
            const focusedBefore = document.activeElement;
            await act(async () => label.click());
            await settle();
            // The click moves focus nowhere, so typing cannot reach the locked field
            expect(document.activeElement).toBe(focusedBefore);
            expect(document.activeElement).not.toBe(control);
            expect(control.getAttribute('aria-expanded')).not.toBe('true');
            expect(document.querySelector('[role="listbox"]')).toBeNull();
        }

        expect(values()).toEqual(before);
        expect(document.querySelector('[role="listbox"]')).toBeNull();
        expect(save?.disabled).toBe(true);
        expect(mutate).not.toHaveBeenCalled();
    });

    // OSS-2014 — an unsaved Market default language must survive the arrival of the global languages
    describe('Market default language while the global languages load', () => {
        const inStore = (market: Record<string, unknown>) => ({
            scope: { kind: 'STORE', storeId: '1' },
            market,
            refresh: () => {},
        });
        const firstMarket = {
            id: '1',
            code: 'default',
            availableLanguageCodes: ['en', 'de'],
            defaultLanguageCode: 'en',
        };
        const isGlobalSettingsQuery = (document: unknown) =>
            JSON.stringify(document).includes('GlobalSettingsLanguages');
        const onClose = vi.fn();
        let client: QueryClient;
        let release: () => void;

        beforeEach(() => {
            const held = new Promise<void>(resolve => (release = resolve));
            // Holds only GlobalSettingsLanguages; the language list of the selectors answers at once
            query.mockImplementation(async (document: unknown) => {
                if (isGlobalSettingsQuery(document)) {
                    await held;
                }
                return { globalSettings: { id: '1', availableLanguages: ['de', 'en', 'fr'] } };
            });
            mutate.mockImplementation(async (_document: unknown, { input }: { input: object }) => ({
                updateMarket: { code: 'default', ...input },
            }));
            // One object for the whole test, as the scope provider keeps it
            mocks.scope = inStore(firstMarket);
            client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
            onClose.mockReset();
            // The test DOM has no CSS.escape, which the open Select uses
            if (!globalThis.CSS?.escape) {
                vi.stubGlobal('CSS', { escape: (value: string) => value });
            }
        });

        afterEach(() => {
            mocks.scope = undefined;
            vi.unstubAllGlobals();
        });

        function show(isOpen: boolean) {
            act(() =>
                root.render(
                    <QueryClientProvider client={client}>
                        <I18nProvider i18n={i18n}>
                            <ManageLanguagesDialog open={isOpen} onClose={onClose} />
                        </I18nProvider>
                    </QueryClientProvider>,
                ),
            );
        }

        const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
        const defaultLanguage = () => controlOf('Default Language') as HTMLButtonElement;

        async function choose(language: string) {
            await act(async () => defaultLanguage().click());
            const option = await screen.findByRole('option', { name: language });
            // A Select takes an option only after the pointer moved onto it and went down there
            await act(async () => {
                for (const type of [
                    'pointerover',
                    'mousemove',
                    'pointerdown',
                    'mousedown',
                    'pointerup',
                    'mouseup',
                ]) {
                    option.dispatchEvent(new MouseEvent(type, { bubbles: true }));
                }
                option.click();
            });
            await settle();
            expect(screen.queryByRole('listbox')).toBeNull();
        }

        /** Answers the held request and waits until the dialog has applied its answer. */
        async function releaseGlobalLanguages() {
            await act(async () => release());
            // Shown only once the answer is in the form: the global field and its languages
            await waitForText('Select from globally available languages for this market');
            expect(text()).not.toContain('Loading global settings...');
        }

        function expectGerman() {
            expect(defaultLanguage().textContent).toContain('German (DE)');
            expect(button('Save Changes').disabled).toBe(false);
        }

        async function saveAndExpectMarketUpdate(input: object) {
            await act(async () => button('Save Changes').click());
            await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
            expect(mutate).toHaveBeenCalledTimes(1);
            const [document, variables] = mutate.mock.calls[0];
            expect(JSON.stringify(document)).toContain('UpdateMarketLanguages');
            expect(JSON.stringify(document)).not.toContain('UpdateGlobalSettingsLanguages');
            expect(variables).toEqual({ input });
        }

        it('keeps a default chosen while the global languages load', async () => {
            show(true);
            await waitForText('Loading global settings...');
            // The real request is out and unanswered
            expect(query.mock.calls.filter(([document]) => isGlobalSettingsQuery(document))).toHaveLength(1);
            expect(defaultLanguage().textContent).toContain('English (EN)');
            expect(button('Save Changes').disabled).toBe(true);

            await choose('German (DE)');
            expect(text()).toContain('Loading global settings...');
            expectGerman();

            await releaseGlobalLanguages();
            expectGerman();
            expect(mutate).not.toHaveBeenCalled();

            await saveAndExpectMarketUpdate({
                id: '1',
                availableLanguageCodes: ['en', 'de'],
                defaultLanguageCode: 'de',
            });
        });

        it('keeps a default chosen after the global languages loaded', async () => {
            show(true);
            await releaseGlobalLanguages();

            await choose('German (DE)');
            expectGerman();
            expect(mutate).not.toHaveBeenCalled();
        });

        it('shows the saved default again when the dialog opens after Cancel', async () => {
            show(true);
            await releaseGlobalLanguages();
            await choose('German (DE)');
            expectGerman();

            await act(async () => button('Cancel').click());
            expect(onClose).toHaveBeenCalled();
            show(false);
            await settle();
            show(true);
            await waitForText('Default Language');

            expect(defaultLanguage().textContent).toContain('English (EN)');
            expect(button('Save Changes').disabled).toBe(true);
            expect(mutate).not.toHaveBeenCalled();
        });

        it('shows the saved values of another Market when the Market changes', async () => {
            show(true);
            await releaseGlobalLanguages();
            await choose('German (DE)');
            expectGerman();

            mocks.scope = inStore({
                id: '2',
                code: 'second',
                availableLanguageCodes: ['en', 'fr'],
                defaultLanguageCode: 'fr',
            });
            show(true);
            await waitForText('French (FR)');

            expect(defaultLanguage().textContent).toContain('French (FR)');
            expect(button('Save Changes').disabled).toBe(true);

            await choose('English (EN)');
            await saveAndExpectMarketUpdate({
                id: '2',
                availableLanguageCodes: ['en', 'fr'],
                defaultLanguageCode: 'en',
            });
        });

        it('does not carry an unsaved global edit to another Market', async () => {
            show(true);
            await releaseGlobalLanguages();

            // German is the first chip of the global field, which also drops it from the Market
            await act(async () => button('Remove German').click());
            await settle();
            expect(screen.queryByRole('button', { name: 'Remove German' })).toBeNull();
            expect(button('Save Changes').disabled).toBe(false);

            mocks.scope = inStore({
                id: '2',
                code: 'second',
                availableLanguageCodes: ['en', 'fr'],
                defaultLanguageCode: 'fr',
            });
            show(true);
            await waitForText('French (FR)');

            // The global field starts over from the saved languages, German included
            expect(screen.getAllByRole('button', { name: 'Remove German' })).toHaveLength(1);
            expect(defaultLanguage().textContent).toContain('French (FR)');
            expect(button('Save Changes').disabled).toBe(true);

            await choose('English (EN)');
            await saveAndExpectMarketUpdate({
                id: '2',
                availableLanguageCodes: ['en', 'fr'],
                defaultLanguageCode: 'en',
            });
        });
    });
});
