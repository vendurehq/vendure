import { CommandDialog } from '@/vdb/components/ui/command.js';
import {
    CommandPaletteSourceGroup,
    CommandPaletteSourceSearchOptions,
    DashboardCommandPaletteSourceDefinition,
} from '@/vdb/framework/extension-api/types/command-palette.js';
import { globalRegistry } from '@/vdb/framework/registry/global-registry.js';
import { HotkeysProvider } from '@tanstack/react-hotkeys';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { CommandPaletteProvider } from './command-palette.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { navigate, permissions, navMenu } = vi.hoisted(() => {
    const held = new Set<string>();
    return {
        navigate: vi.fn(),
        permissions: {
            held,
            result: {
                hasPermissions: (names: string[]) => names.some(name => held.has(name)),
                permissionsLoaded: true,
            },
        },
        navMenu: [
            { id: 'products', title: 'Products', url: '/products', placement: 'top' },
            { id: 'orders', title: 'Orders', url: '/orders', placement: 'top' },
        ],
    };
});

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@lingui/react', () => ({
    useLingui: () => ({
        i18n: { t: (value: string) => value },
        _: (descriptor: { message?: string; id: string }) => descriptor.message ?? descriptor.id,
    }),
    Trans: ({ message, id }: { message?: string; id: string }) => message ?? id,
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({ usePermissions: () => permissions.result }));
vi.mock('@/vdb/framework/extension-api/use-dashboard-extensions.js', () => ({
    useDashboardExtensions: () => ({ extensionsLoaded: true }),
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => ({ settings: {} }) }));
vi.mock('@/vdb/hooks/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('./use-resolved-nav-menu.js', () => ({
    useResolvedNavMenu: (_: unknown, options?: { whilePending?: string }) =>
        permissions.result.permissionsLoaded || options?.whilePending !== 'none' ? navMenu : [],
}));

type Search = DashboardCommandPaletteSourceDefinition['search'];

/** A group with one link for each title. */
function results(...titles: string[]): CommandPaletteSourceGroup[] {
    return [{ items: titles.map(title => ({ id: title, title, url: `/records/${title}` })) }];
}

/** A search whose answers the test gives, by search text. */
function heldSearch() {
    const calls: Array<CommandPaletteSourceSearchOptions & { resolve: (groups: any) => void }> = [];
    const search = vi.fn<Search>(
        options => new Promise(resolve => void calls.push({ ...options, signal: options.signal, resolve })),
    );
    const answer = (text: string, groups: CommandPaletteSourceGroup[]) =>
        act(async () => {
            calls.find(call => call.search === text)?.resolve(groups);
            await vi.advanceTimersByTimeAsync(10);
        });
    return { search, calls, answer };
}

describe('command palette sources', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let consoleError: ReturnType<typeof vi.spyOn>;

    async function wait(ms = 0) {
        await act(() => vi.advanceTimersByTimeAsync(ms));
        // React applies what the timers changed when `act` ends. Let the answers to that arrive too.
        await act(() => vi.advanceTimersByTimeAsync(10));
    }
    const rows = () =>
        [...document.querySelectorAll('[cmdk-item] [data-slot="command-item-label"]')].map(
            row => row.textContent,
        );
    const selected = () =>
        document.querySelector('[cmdk-item][data-selected="true"] [data-slot="command-item-label"]')
            ?.textContent;
    const input = () => document.querySelector<HTMLInputElement>('[cmdk-input]') as HTMLInputElement;
    const skeletons = () => document.querySelectorAll('[data-slot="loading-state"]').length;
    const listText = () => document.querySelector('[cmdk-list]')?.textContent;

    async function press(key: string, init: KeyboardEventInit = {}) {
        act(() => {
            (document.activeElement ?? document.body).dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
            );
        });
        await wait();
    }

    /** Changes the search text, without letting any time pass. */
    function change(text: string) {
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(), text);
            input().dispatchEvent(new Event('input', { bubbles: true }));
        });
    }

    /** Types without waiting for the debounce. */
    async function type(text: string) {
        change(text);
        await wait();
    }

    async function open(...sources: DashboardCommandPaletteSourceDefinition[]) {
        globalRegistry.set(
            'commandPaletteSourceRegistry',
            () => new Map(sources.map(source => [source.id, source])),
        );
        act(() => {
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <CommandPaletteProvider>{null}</CommandPaletteProvider>
                </QueryClientProvider>,
            );
        });
        await press('k', { ctrlKey: true });
        act(() => input().focus());
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        vi.stubGlobal('PointerEvent', MouseEvent);
        Element.prototype.scrollIntoView = vi.fn();
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        permissions.held.clear();
        permissions.result.permissionsLoaded = true;
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        navigate.mockReset();
    });

    it('lists the pages at once, then the results of each source in the given order', async () => {
        const slow = heldSearch();
        // Neither title matches "orders": the palette must not filter or sort what a source returns
        const search: Search = async options => (options.search ? results('Zebra', 'Apple') : []);
        await open({ id: 'slow', title: 'Slow', search: slow.search }, { id: 'fast', title: 'Fast', search });
        expect(rows()).toEqual(['Products', 'Orders']);

        await type('orders');
        expect(rows()).toEqual(['Orders']);
        expect(skeletons()).toBe(2);

        await wait(300);
        expect(rows()).toEqual(['Orders', 'Zebra', 'Apple']);
        expect(skeletons()).toBe(1);

        await slow.answer('orders', results('Slow result'));
        expect(rows()).toEqual(['Orders', 'Slow result', 'Zebra', 'Apple']);
    });

    it('waits for a pause in typing, and ignores the late answer to an old search', async () => {
        const { search, calls, answer } = heldSearch();
        await open({ id: 'records', title: 'Records', search });
        await answer('', []);

        await type('x');
        await type('xy');
        await wait(300);
        await type('xyz');
        await wait(300);
        expect(calls.map(call => call.search)).toEqual(['', 'xy', 'xyz']);
        expect(calls.map(call => call.signal.aborted)).toEqual([false, true, false]);

        await answer('xyz', results('New'));
        await answer('xy', results('Old'));
        expect(rows()).toEqual(['New']);
    });

    it('shows a failure and an empty result only in the source they belong to, and retries', async () => {
        const failing = vi.fn<Search>(async () => results('Recovered'));
        failing.mockResolvedValueOnce([]);
        failing.mockImplementationOnce(() => {
            throw new Error('down');
        });
        await open(
            { id: 'failing', title: 'Failing', search: failing },
            { id: 'empty', title: 'Empty', search: async () => [] },
            { id: 'working', title: 'Working', search: async ({ search }) => results(`Hit ${search}`) },
        );
        await type('orders');
        await wait(300);

        expect(rows()).toEqual(['Orders', 'Could not load search results', 'Hit orders']);
        expect(listText()).toContain('No results');
        expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"failing"'), expect.any(Error));

        await press('ArrowDown');
        expect(selected()).toBe('Could not load search results');
        await press('Enter');
        expect(rows()).toEqual(['Orders', 'Recovered', 'Hit orders']);
    });

    it('never calls a source the administrator lacks the permission for', async () => {
        permissions.held.add('ReadOrder');
        const denied = vi.fn<Search>(async () => results('Secret'));
        const allowed = vi.fn<Search>(async () => results('Allowed'));
        await open(
            { id: 'denied', title: 'Denied', search: denied, requiresPermission: 'ReadCustomer' },
            {
                id: 'allowed',
                title: 'Allowed',
                search: allowed,
                requiresPermission: ['ReadCustomer', 'ReadOrder'],
            },
        );
        await type('a');
        await wait(300);
        expect(denied).not.toHaveBeenCalled();
        expect(allowed).toHaveBeenCalledTimes(2);
        expect(rows()).toContain('Allowed');
    });

    it('keeps the selected entry while results arrive above it, and opens that one', async () => {
        const slow = heldSearch();
        const onEntrySelected = vi.fn(() => {
            expect(navigate).not.toHaveBeenCalled();
            throw new Error('storage is full');
        });
        await open(
            { id: 'slow', title: 'Slow', search: slow.search },
            {
                id: 'fast',
                title: 'Fast',
                search: async ({ search }) => (search ? results('First', 'Second') : []),
                onEntrySelected,
            },
        );
        await type('zzz');
        await press('Enter');
        expect(navigate).not.toHaveBeenCalled();

        await wait(300);
        expect(selected()).toBe('First');
        await slow.answer('zzz', results('Late'));
        expect(rows()).toEqual(['Late', 'First', 'Second']);
        expect(selected()).toBe('First');

        await press('Enter');
        expect(onEntrySelected).toHaveBeenCalledWith(expect.objectContaining({ id: 'First' }));
        expect(navigate).toHaveBeenCalledWith({ to: '/records/First' });
    });

    describe('abovePagesWithoutSearch', () => {
        const recent = (search: Search, id = 'recent') => ({
            id,
            title: 'Recent',
            search,
            abovePagesWithoutSearch: true,
        });
        const list = () => document.querySelector('[cmdk-list]');

        it('draws the entries above the pages, selects the first, and keeps results below', async () => {
            await open(
                { id: 'other', title: 'Other', search: async () => results('Other') },
                recent(async ({ search }) => results(search ? 'Hit' : 'Last', 'Older')),
            );
            expect(rows()).toEqual(['Last', 'Older', 'Products', 'Orders', 'Other']);
            expect(selected()).toBe('Last');

            await type('orders');
            await wait(300);
            expect(rows()).toEqual(['Orders', 'Other', 'Hit', 'Older']);

            await type('');
            expect(rows()).toEqual(['Last', 'Older', 'Products', 'Orders', 'Other']);
            expect(selected()).toBe('Last');
        });

        it('draws no row during the wait, and lists late entries below the pages', async () => {
            const { search, answer } = heldSearch();
            await open(recent(search), { id: 'fast', title: 'Fast', search: async () => results('Fast') });
            expect(document.activeElement).toBe(input());
            expect(rows()).toEqual([]);
            expect(list()?.className).toContain('min-h-95');
            await press('Enter');
            expect(navigate).not.toHaveBeenCalled();

            await wait(200);
            expect(rows()).toEqual(['Products', 'Orders', 'Fast']);
            expect(selected()).toBe('Products');
            expect(list()?.className).toContain('min-h-95');

            await answer('', results('Late'));
            expect(rows()).toEqual(['Products', 'Orders', 'Late', 'Fast']);
            expect(selected()).toBe('Products');
            await press('Enter');
            expect(navigate).toHaveBeenCalledWith({ to: '/products' });
        });

        it('shows the same list at once when the administrator clears the search', async () => {
            const above = heldSearch();
            const late = heldSearch();
            await open(recent(above.search, 'above'), recent(late.search, 'late'));
            await above.answer('', results('Last'));
            await wait(200);
            await late.answer('', results('Late'));
            const opened = ['Last', 'Products', 'Orders', 'Late'];
            expect(rows()).toEqual(opened);

            await type('orders');
            await wait(300);
            expect(rows()).toEqual(['Orders']);

            // No time passes between the change and the check
            change('');
            expect(rows()).toEqual(opened);
            expect(selected()).toBe('Last');
            await wait(300);
            expect(rows()).toEqual(opened);
            expect(above.calls.map(call => call.search)).toEqual(['', 'orders']);
        });

        it('does not wait again when the search is cleared before a source has answered', async () => {
            const { search, calls, answer } = heldSearch();
            await open(recent(search));
            await type('orders');
            await wait(300);

            change('');
            expect(rows()).toEqual(['Products', 'Orders']);
            expect(calls[0].signal.aborted).toBe(false);
            await answer('', results('Late'));
            expect(rows()).toEqual(['Products', 'Orders', 'Late']);
            expect(selected()).toBe('Products');
        });

        it('ends the wait when the administrator types, and acts on the search', async () => {
            await open(recent(heldSearch().search));
            expect(rows()).toEqual([]);
            await type('orders');
            expect(input().value).toBe('orders');
            expect(rows()).toEqual(['Orders']);
            await press('Enter');
            expect(navigate).toHaveBeenCalledWith({ to: '/orders' });
        });

        it('ends the wait when every source has answered, with nothing above for a failure', async () => {
            const slow = heldSearch();
            await open(
                recent(async () => {
                    throw new Error('down');
                }, 'failing'),
                recent(slow.search, 'nothing'),
            );
            expect(rows()).toEqual([]);
            await slow.answer('', []);
            expect(rows()).toEqual(['Products', 'Orders', 'Could not load search results']);
            expect(selected()).toBe('Products');
            const headings = [...document.querySelectorAll('[cmdk-group-heading]')];
            expect(headings.map(heading => heading.textContent)).toEqual(['Recent']);
        });

        it('does not wait for a source without the option, or without the permission', async () => {
            const denied = { ...recent(heldSearch().search), requiresPermission: 'ReadCustomer' };
            await open(denied, { id: 'slow', title: 'Slow', search: heldSearch().search });
            expect(rows()).toEqual(['Products', 'Orders']);
            expect(list()?.className).not.toContain('min-h-95');
        });
    });

    describe('hideNoResults', () => {
        const announced = () => document.querySelector('[role="status"].sr-only')?.textContent;

        it('draws nothing while a typed search loads, then its results or its failure', async () => {
            const { search, answer } = heldSearch();
            const failing = vi.fn<Search>(async () => results('Recovered'));
            failing.mockResolvedValueOnce([]);
            failing.mockRejectedValueOnce(new Error('down'));
            await open(
                { id: 'quiet', title: 'Quiet', search, hideNoResults: true },
                { id: 'failing', title: 'Failing', search: failing, hideNoResults: true },
                { id: 'loud', title: 'Loud', search: heldSearch().search },
            );
            // The empty search shows the placeholder rows
            expect(skeletons()).toBe(2);

            await type('orders');
            expect(skeletons()).toBe(1);
            expect(listText()).toContain('Loud');
            expect(listText()).not.toContain('Quiet');
            expect(listText()).not.toContain('Failing');

            await wait(300);
            expect(skeletons()).toBe(1);
            expect(listText()).not.toContain('Quiet');
            expect(rows()).toEqual(['Orders', 'Could not load search results']);
            expect(announced()).toBe('Failing: Could not load search results');

            await answer('orders', results('Late'));
            expect(listText()).toContain('Quiet');
            expect(rows()).toEqual(['Orders', 'Late', 'Could not load search results']);
            expect(selected()).toBe('Orders');

            await press('End');
            await press('Enter');
            expect(rows()).toEqual(['Orders', 'Late', 'Recovered']);
        });

        it('says that it searches until all sources have answered, then that nothing matches', async () => {
            const first = heldSearch();
            const second = heldSearch();
            await open(
                { id: 'first', title: 'First', search: first.search, hideNoResults: true },
                { id: 'second', title: 'Second', search: second.search, hideNoResults: true },
            );
            await type('zzz');
            expect(listText()).toBe('Searching…');
            expect(announced()).toBe('Searching…');

            await wait(300);
            await first.answer('zzz', []);
            expect(listText()).toBe('Searching…');
            expect(announced()).toBe('Searching…');

            await second.answer('zzz', []);
            expect(listText()).toContain('No results for');
            expect(listText()).not.toContain('Searching');
            expect(announced()).toContain('No results for');
        });

        it('does not say that it searches while another source shows its state', async () => {
            const { search, answer } = heldSearch();
            await open(
                { id: 'quiet', title: 'Quiet', search: heldSearch().search, hideNoResults: true },
                { id: 'loud', title: 'Loud', search },
            );
            await type('zzz');
            await wait(300);
            expect(skeletons()).toBe(1);
            expect(listText()).not.toContain('Searching');

            await answer('zzz', []);
            expect(listText()).toBe('LoudNo results');
            expect(announced()).toBe('Loud: No results');
        });

        it.each([
            { order: 'before', answers: ['quick', 'slow'], expected: ['quick', 'slow'] },
            { order: 'after', answers: ['slow', 'quick'], expected: ['quick', 'slow'] },
        ])(
            'keeps the selection when the source above answers $order the source below',
            async ({ answers, expected }) => {
                const held: Record<string, ReturnType<typeof heldSearch>> = {
                    quick: heldSearch(),
                    slow: heldSearch(),
                };
                await open(
                    { id: 'quick', title: 'Quick', search: held.quick.search, hideNoResults: true },
                    { id: 'slow', title: 'Slow', search: held.slow.search, hideNoResults: true },
                );
                await type('zzz');
                await wait(300);
                await held[answers[0]].answer('zzz', results(answers[0]));
                expect(selected()).toBe(answers[0]);

                await held[answers[1]].answer('zzz', results(answers[1]));
                expect(rows()).toEqual(expected);
                expect(selected()).toBe(answers[0]);
                await press('Enter');
                expect(navigate).toHaveBeenCalledWith({ to: `/records/${answers[0]}` });
            },
        );

        it('shows the loading and the empty state while a filter of the source is picked', async () => {
            const { search, answer } = heldSearch();
            await open({
                id: 'quiet',
                title: 'Quiet',
                search,
                hideNoResults: true,
                filter: { label: 'Type', options: [{ value: 'a', label: 'Type A' }] },
            });
            const option = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].at(-1);
            act(() => option?.click());
            await type('zzz');
            await wait(300);
            expect(skeletons()).toBe(1);
            expect(listText()).toContain('Quiet');

            await answer('zzz', []);
            expect(announced()).toBe('Quiet: No results');
        });
    });

    it('opens the entry at once when onEntrySelected is async, and logs its rejection', async () => {
        let reject: (error: Error) => void = () => undefined;
        const onEntrySelected = vi.fn(() => {
            expect(navigate).not.toHaveBeenCalled();
            return new Promise<void>((_, fail) => (reject = fail));
        });
        await open({
            id: 'records',
            title: 'Records',
            search: async () => results('Record'),
            onEntrySelected,
        });
        await press('End');
        await press('Enter');
        expect(onEntrySelected).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith({ to: '/records/Record' });
        expect(consoleError).not.toHaveBeenCalled();

        const error = new Error('storage is full');
        reject(error);
        await wait();
        expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('"records"'), error);
    });

    it('narrows the palette to one source while its filter is picked, until it closes', async () => {
        const search = vi.fn<Search>(async options => results(`Type ${options.filter ?? 'any'}`));
        const other = vi.fn<Search>(async () => results('Other'));
        const options = vi.fn(() => [{ value: 'all', label: 'Everything' }]);
        const radio = (label: string) =>
            [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
                el => el.textContent === label,
            );
        await open(
            { id: 'records', title: 'Records', search, filter: { label: 'Type', options } },
            { id: 'other', title: 'Other', search: other },
        );
        expect(rows()).toEqual(['Products', 'Orders', 'Type any', 'Other']);

        act(() => radio('Everything')?.click());
        await wait();
        expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ search: '', filter: 'all' }));
        expect(rows()).toEqual(['Type all']);
        expect(selected()).toBe('Type all');

        await press('k', { ctrlKey: true });
        await wait(1000);
        await press('k', { ctrlKey: true });
        expect(options).toHaveBeenCalledTimes(2);
        expect(radio('All')?.getAttribute('aria-checked')).toBe('true');
        expect(rows()).toEqual(['Products', 'Orders', 'Type any', 'Other']);
    });

    it('puts the filter options of a source in a row that scrolls sideways', async () => {
        const search = vi.fn<Search>(async () => results('Type any'));
        await open({
            id: 'records',
            title: 'Records',
            search,
            filter: { label: 'Type', options: [{ value: 'a', label: 'Type A' }] },
        });

        const radios = [...document.querySelectorAll('[role="radio"]')];
        expect(radios.map(radio => radio.textContent)).toEqual(['All', 'Type A']);
        const viewport = radios[0].closest('[data-slot="scroll-row-viewport"]');
        expect(viewport?.closest('[data-scroll-row]')).toBeInstanceOf(HTMLElement);
        expect(viewport?.contains(radios[1])).toBe(true);
    });

    describe('Mod+K', () => {
        const palette = () => document.querySelector('[data-command-palette][data-open]');
        const render = (platform?: 'mac') =>
            act(() =>
                root.render(
                    <HotkeysProvider defaultOptions={{ platform }}>
                        <QueryClientProvider client={new QueryClient()}>
                            <CommandPaletteProvider>
                                <input id="field" />
                            </CommandPaletteProvider>
                        </QueryClientProvider>
                    </HotkeysProvider>,
                ),
            );

        beforeEach(() => {
            globalRegistry.set('commandPaletteSourceRegistry', () => new Map());
        });

        it('takes only the key of the platform', async () => {
            render('mac');
            await press('k', { ctrlKey: true });
            expect(palette()).toBeNull();
            await press('k', { metaKey: true });
            expect(palette()).not.toBeNull();

            act(() => root.unmount());
            root = createRoot(container);
            render();
            await press('k', { metaKey: true });
            expect(palette()).toBeNull();
            await press('k', { ctrlKey: true });
            expect(palette()).not.toBeNull();
        });

        it('works from a text field and by key position on a layout without a K', async () => {
            render();
            act(() => document.querySelector<HTMLInputElement>('#field')?.focus());
            await press('л', { ctrlKey: true, code: 'KeyK' });
            expect(palette()).not.toBeNull();
        });

        it('returns the focus on close, to the heading or the content when the element is gone', async () => {
            render();
            const main = container.appendChild(document.createElement('main'));
            main.tabIndex = -1;
            const field = document.querySelector<HTMLInputElement>('#field');
            act(() => field?.focus());
            await press('k', { ctrlKey: true });
            expect(document.activeElement).toBe(input());
            await press('Escape');
            expect(document.activeElement).toBe(field);

            const opener = container.appendChild(document.createElement('button'));
            act(() => opener.focus());
            await press('k', { ctrlKey: true });
            opener.remove();
            await press('Escape');
            expect(document.activeElement).toBe(main);

            // The page heading comes before the page content
            const heading = main.appendChild(document.createElement('h1'));
            const other = container.appendChild(document.createElement('button'));
            act(() => other.focus());
            await press('k', { ctrlKey: true });
            other.remove();
            await press('Escape');
            expect(document.activeElement).toBe(heading);
        });

        it('changes the state once for each press, however long the keys are held', async () => {
            render();
            const isOpen = () => palette() !== null;
            const release = () =>
                act(() => {
                    (document.activeElement ?? document.body).dispatchEvent(
                        new KeyboardEvent('keyup', { key: 'k', ctrlKey: true, bubbles: true }),
                    );
                });
            for (const expected of [true, false, true]) {
                await press('k', { ctrlKey: true });
                expect(isOpen()).toBe(expected);
                await press('k', { ctrlKey: true, repeat: true });
                expect(isOpen()).toBe(expected);
                await press('k', { ctrlKey: true, repeat: true });
                expect(isOpen()).toBe(expected);
                release();
                expect(isOpen()).toBe(expected);
            }
        });

        it('does nothing during text composition', async () => {
            render();
            await press('k', { ctrlKey: true, isComposing: true });
            expect(palette()).toBeNull();
        });

        it('does nothing but block the browser while another dialog is open', async () => {
            render();
            const dialog = container.appendChild(document.createElement('div'));
            dialog.setAttribute('role', 'dialog');
            const event = new KeyboardEvent('keydown', {
                key: 'k',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            });
            act(() => void document.body.dispatchEvent(event));
            await wait();
            expect(palette()).toBeNull();
            expect(event.defaultPrevented).toBe(true);

            // A popover is not a modal dialog
            dialog.dataset.slot = 'popover-content';
            await press('k', { ctrlKey: true });
            expect(palette()).not.toBeNull();
        });

        it('leaves the keys to the command dialog of an extension until that closes', async () => {
            const host = document.body.appendChild(document.createElement('div'));
            const extension = createRoot(host);
            onTestFinished(() => {
                act(() => extension.unmount());
                host.remove();
            });
            const showExtensionDialog = (shown: boolean) =>
                act(() =>
                    extension.render(
                        <CommandDialog title="Move to" open={shown}>
                            {null}
                        </CommandDialog>,
                    ),
                );
            render();
            showExtensionDialog(true);
            await press('k', { ctrlKey: true });
            expect(input()).toBeNull();

            showExtensionDialog(false);
            await press('k', { ctrlKey: true });
            expect(input()).not.toBeNull();
            await press('k', { ctrlKey: true });
            expect(input()).toBeNull();
        });
    });

    it('lists no page while the permissions are unknown', async () => {
        permissions.result.permissionsLoaded = false;
        await open();
        expect(rows()).toEqual([]);
    });
});
