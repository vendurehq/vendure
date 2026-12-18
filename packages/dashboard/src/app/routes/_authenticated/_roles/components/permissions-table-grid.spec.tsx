import { I18n, Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PermissionsTableGrid, withPermissionsAppliedAt } from './permissions-table-grid.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Sections which a single test adds after the ones below
const moreSections = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('@/vdb/hooks/use-grouped-permissions.js', () => ({
    useGroupedPermissions: () => [
        {
            id: 'section-product',
            label: 'Product',
            description: 'Grants permissions on Product',
            permissions: [
                {
                    name: 'CreateProduct',
                    description: 'Grants permission to create Product',
                    assignable: true,
                    scopes: ['GLOBAL'],
                },
                {
                    name: 'ReadProduct',
                    description: 'Grants permission to read Product',
                    assignable: true,
                    scopes: ['GLOBAL', 'STORE'],
                },
                {
                    name: 'UpdateProduct',
                    description: 'Grants permission to update Product',
                    assignable: true,
                    scopes: ['GLOBAL', 'STORE'],
                },
            ],
        },
        {
            id: 'section-superadmin',
            label: 'SuperAdmin',
            description: 'SuperAdmin has unrestricted access to all operations',
            permissions: [
                {
                    name: 'SuperAdmin',
                    description: 'SuperAdmin has unrestricted access to all operations',
                    assignable: true,
                },
            ],
        },
        ...moreSections,
    ],
}));

// jsdom has no layout, so it has neither observer
class FakeObserver {
    observe() {}
    disconnect() {}
}

describe('PermissionsTableGrid', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        vi.stubGlobal('ResizeObserver', FakeObserver);
        vi.stubGlobal('IntersectionObserver', FakeObserver);
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        moreSections.length = 0;
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    function productionI18n(messages: Messages): I18n {
        vi.stubEnv('NODE_ENV', 'production');
        const i18n = setupI18n();
        i18n.loadAndActivate({ locale: 'en', messages });
        return i18n;
    }

    async function render(i18n: I18n) {
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <PermissionsTableGrid value={['ReadProduct']} onChange={() => undefined} readonly />
                </I18nProvider>,
            );
        });
    }

    const toggleAllButtons = () =>
        Array.from(container.querySelectorAll('button')).filter(
            button => button.textContent === 'Toggle all',
        );

    it('drops a permission the role holds but is not offered when another is toggled', async () => {
        const onChange = vi.fn();
        await act(async () => {
            root.render(
                <I18nProvider i18n={productionI18n({})}>
                    <PermissionsTableGrid
                        value={['CreateProduct', 'ReadProduct']}
                        onChange={onChange}
                        ownerKind="STORE"
                    />
                </I18nProvider>,
            );
        });
        // CreateProduct is global-only, so a Store role is not offered it
        expect(container.querySelector('[id$="-CreateProduct"]')).toBeNull();

        const update = container.querySelector<HTMLElement>('[id$="-UpdateProduct"]');
        expect(update).not.toBeNull();
        await act(async () => {
            update?.click();
        });

        expect(onChange).toHaveBeenCalledWith(['ReadProduct', 'UpdateProduct']);
    });

    // OSS-1537 — the page block is already a card, so the list draws no frame of its own
    it('lists the sections as rows named after the section, without a frame', async () => {
        await render(productionI18n({}));

        const list = container.querySelector('[role="list"]');
        const items = Array.from(
            list?.querySelectorAll('[data-slot="list-row"][role="listitem"] > [role="group"]') ?? [],
        );
        expect(items.map(item => item.getAttribute('aria-label'))).toEqual(['Product', 'SuperAdmin']);

        for (const wrapper of [list, ...items.map(item => item.parentElement)]) {
            expect(wrapper?.className.split(' ')).not.toContain('border');
        }
    });

    // OSS-1923 — a second copy of the controls for another width would take the focus with it when hidden
    it('renders each switch and "Toggle all" button once', async () => {
        const onChange = vi.fn();
        await act(async () => {
            root.render(
                <I18nProvider i18n={productionI18n({})}>
                    <PermissionsTableGrid value={['ReadProduct']} onChange={onChange} />
                </I18nProvider>,
            );
        });

        const labels = Array.from(container.querySelectorAll('label'));
        expect(labels.map(label => label.getAttribute('aria-label'))).toEqual([
            'CreateProduct',
            'ReadProduct',
            'UpdateProduct',
            'SuperAdmin',
        ]);
        expect(container.querySelectorAll('[role="switch"]')).toHaveLength(4);

        // SuperAdmin is a single permission, so only Product has the button
        const toggleAll = toggleAllButtons();
        expect(toggleAll).toHaveLength(1);
        await act(async () => {
            toggleAll[0].click();
        });
        expect(onChange).toHaveBeenCalledWith(['ReadProduct', 'CreateProduct', 'UpdateProduct']);
    });

    it('keeps the focused switch when a change of owner drops the section above it', async () => {
        const i18n = productionI18n({});
        const renderFor = (ownerKind: 'GLOBAL' | 'SELLER') =>
            act(async () => {
                root.render(
                    <I18nProvider i18n={i18n}>
                        <PermissionsTableGrid value={[]} onChange={() => undefined} ownerKind={ownerKind} />
                    </I18nProvider>,
                );
            });
        await renderFor('GLOBAL');
        const switches = container.querySelectorAll<HTMLElement>('[role="switch"]');
        const superAdmin = switches[switches.length - 1];
        superAdmin.focus();

        // No Product permission applies to a Seller
        await renderFor('SELLER');
        expect(container.querySelectorAll('[role="switch"]')).toHaveLength(1);
        expect(container.querySelector('[role="switch"]')).toBe(superAdmin);
        expect(document.activeElement).toBe(superAdmin);
    });

    it('keeps a permission apart from a group with the same label', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const permission = (name: string) => ({ name, description: name, assignable: true });
        moreSections.push(
            { id: 'section-foo', label: 'Foo', description: 'Foo', permissions: [permission('Foo')] },
            { id: 'section-foo', label: 'Foo', description: 'Foo', permissions: [permission('ReadFoo')] },
        );
        await render(productionI18n({}));

        const ids = Array.from(container.querySelectorAll('[id]'), element => element.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(container.querySelectorAll('[role="group"][aria-label="Foo"]')).toHaveLength(2);
        // React reports a duplicate key as an error
        expect(error).not.toHaveBeenCalled();
    });

    it('shows disabled switches and no "Toggle all" when read-only', async () => {
        await render(productionI18n({}));

        const switches = Array.from(container.querySelectorAll('[role="switch"]'));
        expect(switches).toHaveLength(4);
        expect(switches.every(el => el.getAttribute('aria-disabled') === 'true')).toBe(true);
        expect(toggleAllButtons()).toHaveLength(0);
    });

    // OSS-1936 — a screen reader gets the text which the tooltip of a switch shows
    describe('switch description', () => {
        const descriptions = () =>
            Array.from(container.querySelectorAll('[role="switch"]'), element => {
                const id = element.getAttribute('aria-describedby');
                // The attribute is a list of ids, so an id with a space would point at nothing
                return id === null ? null : document.getElementById(id)?.textContent;
            });

        it.each([{ readonly: false }, { readonly: true }])(
            'is the translated text of the permission (readonly: $readonly)',
            async ({ readonly }) => {
                const permission = (name: string, description: string) => ({
                    name,
                    description,
                    assignable: true,
                });
                moreSections.push(
                    {
                        id: 'section-sync-stock',
                        label: 'Sync stock',
                        description: 'Allows to sync the stock',
                        permissions: [permission('Sync stock', 'Allows to sync the stock')],
                    },
                    {
                        id: 'section-blank',
                        label: 'Blank',
                        description: ' ',
                        permissions: [permission('Blank', ' ')],
                    },
                );
                const i18n = productionI18n({
                    'Grants permission to read Product': ['Produkte lesen'],
                });
                await act(async () => {
                    root.render(
                        <I18nProvider i18n={i18n}>
                            <PermissionsTableGrid value={[]} onChange={() => undefined} readonly={readonly} />
                        </I18nProvider>,
                    );
                });

                expect(descriptions()).toEqual([
                    'Grants permission to create Product',
                    'Produkte lesen',
                    'Grants permission to update Product',
                    'SuperAdmin has unrestricted access to all operations',
                    'Allows to sync the stock',
                    null,
                ]);
                const ids = Array.from(container.querySelectorAll('[id]'), element => element.id);
                expect(new Set(ids).size).toBe(ids.length);
            },
        );
    });

    // OSS-1936 — the keyboard can open the description of a section, not only the pointer
    describe('section help', () => {
        const permission = (name: string, description: string) => ({ name, description, assignable: true });
        const helpOf = (label: string) =>
            container.querySelector<HTMLElement>(
                `[role="group"][aria-label="${label}"] button[aria-label="${label}"]`,
            );
        const iconOf = (label: string) =>
            container.querySelector(`[role="group"][aria-label="${label}"] svg.lucide-info`);
        const descriptionOf = (element: HTMLElement | null) =>
            document.getElementById(element?.getAttribute('aria-describedby') ?? '')?.textContent;

        async function renderEditable(i18n = productionI18n({}), ownerKind: 'GLOBAL' | 'STORE' = 'GLOBAL') {
            await act(async () => {
                root.render(
                    <I18nProvider i18n={i18n}>
                        <PermissionsTableGrid value={[]} onChange={() => undefined} ownerKind={ownerKind} />
                    </I18nProvider>,
                );
            });
        }

        it('is a button with the translated name and description of the section', async () => {
            await renderEditable(
                productionI18n({
                    Product: ['Produkt'],
                    'Grants permissions on Product': ['Rechte an Produkten'],
                }),
            );

            const help = helpOf('Produkt');
            // The page is a form, which any other type would submit
            expect(help?.getAttribute('type')).toBe('button');
            expect(help?.tabIndex).toBe(0);
            expect(descriptionOf(help)).toBe('Rechte an Produkten');
        });

        it('adds no tab stop for a text which a switch of the section shows', async () => {
            moreSections.push({
                id: 'section-warehouse',
                label: 'Warehouse',
                description: 'Allows to create warehouses',
                permissions: [
                    {
                        ...permission('CreateWarehouse', 'Allows to create warehouses'),
                        scopes: ['GLOBAL'],
                    },
                    permission('ReadWarehouse', 'Allows to read warehouses'),
                ],
            });
            await renderEditable();
            for (const label of ['SuperAdmin', 'Warehouse']) {
                expect(helpOf(label)).toBeNull();
                expect(iconOf(label)).not.toBeNull();
            }

            // A Store role is not offered CreateWarehouse, the switch with the same text
            await renderEditable(undefined, 'STORE');
            expect(helpOf('Warehouse')).not.toBeNull();
        });

        it.each([
            { label: 'Product', description: 'Grants permissions on Product', readonly: false },
            // Its icon is no tab stop, as the switch shows the same text
            {
                label: 'SuperAdmin',
                description: 'SuperAdmin has unrestricted access to all operations',
                readonly: false,
            },
            {
                label: 'SuperAdmin',
                description: 'SuperAdmin has unrestricted access to all operations',
                readonly: true,
            },
        ])(
            'opens on a press, also after Escape, and changes no permission ($label, readonly: $readonly)',
            async ({ label, description, readonly }) => {
                const onChange = vi.fn();
                const onSubmit = vi.fn((event: Event) => event.preventDefault());
                container.addEventListener('submit', onSubmit);
                await act(async () => {
                    root.render(
                        <I18nProvider i18n={productionI18n({})}>
                            <form>
                                <PermissionsTableGrid value={[]} onChange={onChange} readonly={readonly} />
                            </form>
                        </I18nProvider>,
                    );
                });
                const tooltips = () =>
                    Array.from(
                        document.querySelectorAll('[data-slot="tooltip-content"]:not([data-closed])'),
                        tooltip => tooltip.textContent,
                    );
                const press = () =>
                    act(async () => {
                        iconOf(label)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    });

                await press();
                expect(tooltips()).toEqual([description]);
                // A second press does not hide the text
                await press();
                expect(tooltips()).toEqual([description]);

                await act(async () => {
                    document.body.dispatchEvent(
                        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
                    );
                });
                expect(tooltips()).toEqual([]);
                await press();
                expect(tooltips()).toEqual([description]);

                expect(onChange).not.toHaveBeenCalled();
                expect(onSubmit).not.toHaveBeenCalled();
            },
        );

        it('keeps the tab stop of a single permission with a text of its own', async () => {
            moreSections.push({
                id: 'section-ledger',
                label: 'Ledger',
                description: 'Grants permissions on Ledger',
                permissions: [permission('ReadLedger', 'Grants permission to read Ledger')],
            });
            await renderEditable();

            expect(descriptionOf(helpOf('Ledger'))).toBe('Grants permissions on Ledger');
        });

        it('is left out without a description', async () => {
            moreSections.push({
                id: 'section-blank',
                label: 'Blank',
                description: ' ',
                permissions: [permission('Blank', ' ')],
            });
            await renderEditable();

            expect(helpOf('Blank')).toBeNull();
            expect(iconOf('Blank')).toBeNull();
        });

        it.each([
            { wasInView: true, early: undefined, scrolls: true },
            { wasInView: false, early: undefined, scrolls: false },
            // The browser can report the view after the change before it reports the new size
            { wasInView: true, early: false, scrolls: true },
            { wasInView: false, early: true, scrolls: false },
        ])(
            'stays in view when the layout changes, if it was in view before (%o)',
            async ({ wasInView, early, scrolls }) => {
                class TestObserver {
                    targets: Element[] = [];
                    constructor(readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
                    observe(target: Element) {
                        this.targets.push(target);
                    }
                    unobserve() {}
                    disconnect() {
                        this.targets = [];
                    }
                }
                const viewObservers: TestObserver[] = [];
                const sizeObservers: TestObserver[] = [];
                const recordIn = (observers: TestObserver[]) =>
                    class extends TestObserver {
                        constructor(callback: TestObserver['callback']) {
                            super(callback);
                            observers.push(this);
                        }
                    };
                vi.stubGlobal('IntersectionObserver', recordIn(viewObservers));
                vi.stubGlobal('ResizeObserver', recordIn(sizeObservers));
                await renderEditable();
                // The list makes its observer when it mounts, before a tooltip opens and makes its own
                const [viewObserver] = viewObservers;
                const list = container.querySelector<HTMLElement>('[role="list"]');
                const sizeObserver = sizeObservers.find(({ targets }) => targets.some(t => t === list));
                const help = helpOf('Product');
                if (!list || !help || !sizeObserver) {
                    throw new Error('The list, its observer or the help is missing');
                }
                help.scrollIntoView = vi.fn();

                await act(async () => help.focus());
                expect(viewObserver.targets).toEqual([help]);
                viewObserver.callback([{ isIntersecting: wasInView }]);
                list.style.gridTemplateColumns = '1fr 1fr';
                if (early !== undefined) {
                    viewObserver.callback([{ isIntersecting: early }]);
                }
                sizeObserver.callback([]);

                expect(vi.mocked(help.scrollIntoView).mock.calls).toEqual(
                    scrolls ? [[{ block: 'nearest' }]] : [],
                );
            },
        );

        it('is a tab stop in every section when read-only, where no switch takes the focus', async () => {
            await render(productionI18n({}));

            const switches = Array.from(container.querySelectorAll<HTMLElement>('[role="switch"]'));
            expect(switches.every(element => element.tabIndex === -1)).toBe(true);
            expect(descriptionOf(helpOf('Product'))).toBe('Grants permissions on Product');
            expect(descriptionOf(helpOf('SuperAdmin'))).toBe(
                'SuperAdmin has unrestricted access to all operations',
            );
        });
    });

    function uncompiledWarnings() {
        return warn.mock.calls.filter(([message]) => String(message).includes('Uncompiled message detected'));
    }

    it('shows server-provided permission texts as they are when the catalog has no entry', async () => {
        await render(productionI18n({}));

        expect(uncompiledWarnings()).toHaveLength(0);
        expect(container.textContent).toContain('Product');
        expect(container.textContent).toContain('SuperAdmin');
    });

    it('translates permission texts that have a catalog entry', async () => {
        await render(productionI18n({ Product: ['Produkt'], SuperAdmin: ['Superadministrator'] }));

        expect(uncompiledWarnings()).toHaveLength(0);
        expect(container.textContent).toContain('Produkt');
        expect(container.textContent).toContain('Superadministrator');
    });
});

describe('withPermissionsAppliedAt', () => {
    const sections = [
        {
            id: 'a',
            permissions: [
                { name: 'CreateStore', scopes: ['GLOBAL'] },
                { name: 'ReadStore', scopes: ['GLOBAL', 'STORE'] },
            ],
        },
        { id: 'b', permissions: [{ name: 'ReadPoolCustomers', scopes: ['STORE'] }] },
        { id: 'c', permissions: [{ name: 'Custom' }] },
    ];

    it('offers every permission to a global role', () => {
        expect(withPermissionsAppliedAt(sections, 'GLOBAL')).toBe(sections);
    });

    it('offers a Store role the permissions which apply to a Store, and drops empty sections', () => {
        const result = withPermissionsAppliedAt(sections, 'STORE');

        expect(result.map(s => s.permissions.map(p => p.name))).toEqual([
            ['ReadStore'],
            ['ReadPoolCustomers'],
            ['Custom'],
        ]);
        expect(withPermissionsAppliedAt(sections, 'SELLER').map(s => s.id)).toEqual(['c']);
    });
});
