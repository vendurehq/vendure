import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.hoisted(() => vi.fn());
const granted = vi.hoisted(() => ({ permissions: new Set<string>() }));

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        // As the real hook: no permissions asked for is allowed, otherwise any one of them
        hasPermissions: (permissions: string[]) =>
            permissions.length === 0 || permissions.some(item => granted.permissions.has(item)),
    }),
}));
vi.mock('@tanstack/react-router', async original => ({
    ...(await original<typeof import('@tanstack/react-router')>()),
    useNavigate: () => navigate,
}));
vi.mock('virtual:admin-api-schema', () =>
    import('../../../../../../lib/framework/document-introspection/testing-utils.js').then(m =>
        m.getMockSchemaInfo(),
    ),
);

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from '../../../../../../lib/components/ui/dropdown-menu.js';
import { EditProductVariantPricesBulkAction } from '../../../_product-variants/components/product-variant-bulk-actions.js';
import { EditProductPricesBulkAction } from '../../../_products/components/product-bulk-actions.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
// jsdom has no PointerEvent, which Base UI creates for presses on menu items.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const ids = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    navigate.mockReset();
    granted.permissions = new Set(['ReadCatalog', 'UpdatePriceList']);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

// The "Edit prices" bulk actions share EditPricesBulkActionItem. Each wrapper only names its source.
describe.each([
    { Action: EditProductPricesBulkAction, kind: 'products' },
    { Action: EditProductVariantPricesBulkAction, kind: 'variants' },
])('$Action.name', ({ Action, kind }) => {
    /** Opens the Actions menu with the action for the selected ids, and returns its item. */
    async function openWith(selectedRowIds: string[]) {
        const user = userEvent.setup();
        await act(async () =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <DropdownMenu>
                        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <Action selection={[]} selectedRowIds={selectedRowIds} table={{} as never} />
                        </DropdownMenuContent>
                    </DropdownMenu>
                </I18nProvider>,
            ),
        );
        await user.click(container.querySelector('button')!);
        // Base UI finishes opening the popup in animation frames.
        for (let i = 0; i < 5; i++) {
            await act(() => new Promise(resolve => setTimeout(resolve, 20)));
        }
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(element =>
            element.textContent?.startsWith('Edit prices'),
        );
        return { user, item };
    }

    // OSS-2003 — the selection opens in the price editor
    it(`opens the price editor on the selected ${kind}`, async () => {
        const { user, item } = await openWith(['4', '2']);
        await user.click(item!);
        expect(navigate).toHaveBeenCalledWith({
            to: '/price-lists/edit-prices',
            search: { source: `${kind}:4,2` },
        });
    });

    // OSS-2003 — a selection over the limit, also one gathered across pages, is not cut down
    it(`takes up to 100 ${kind}, and says why it is off above that`, async () => {
        const { user, item } = await openWith(ids(100));
        expect(item?.hasAttribute('data-disabled')).toBe(false);
        await user.click(item!);
        expect(navigate.mock.calls[0][0].search.source.split(',')).toHaveLength(100);

        navigate.mockReset();
        const over = await openWith(ids(101));
        expect(over.item?.hasAttribute('data-disabled')).toBe(true);
        expect(over.item?.textContent).toContain(`Select up to 100 ${kind}`);
        await over.user.click(over.item!);
        expect(navigate).not.toHaveBeenCalled();
    });

    // OSS-2003 — only a role that can change price lists gets the action
    it.each([
        ['cannot change price lists', ['ReadCatalog', 'UpdateProduct']],
        ['cannot read price lists', ['ReadProduct', 'UpdatePriceList']],
    ])('is hidden for a role that %s', async (_, permissions) => {
        granted.permissions = new Set(permissions);
        const { item } = await openWith(ids(2));
        expect(item).toBeUndefined();
    });
});
