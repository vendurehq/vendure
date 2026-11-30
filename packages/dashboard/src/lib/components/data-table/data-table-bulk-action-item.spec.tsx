import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import userEvent from '@testing-library/user-event';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogTitle } from '../ui/dialog.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { BulkActionMenu, BulkActionMenuContent } from './bulk-action-menu.js';
import { DataTableBulkActionItem } from './data-table-bulk-action-item.js';

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => true }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
// jsdom has no PointerEvent, which Base UI creates for keyboard presses on menu items.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

// A bulk action with its own dialog, as `AssignToChannelBulkAction` has. It asks
// to keep the menu open, as the built-in actions did to keep their dialog alive.
function OwnDialogAction() {
    const [open, setOpen] = useState(false);
    return (
        <>
            <DataTableBulkActionItem label="Assign" closeOnClick={false} onClick={() => setOpen(true)} />
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogTitle>Assign dialog</DialogTitle>
                    <input aria-label="Search" />
                </DialogContent>
            </Dialog>
        </>
    );
}

function Items({ onDelete }: Readonly<{ onDelete: () => void }>) {
    return (
        <>
            <DataTableBulkActionItem
                label="Delete"
                confirmationTitle="Delete 2 products?"
                confirmationText="This cannot be undone."
                confirmLabel="Delete"
                onClick={onDelete}
            />
            <OwnDialogAction />
        </>
    );
}

function BulkMenu({ onDelete }: Readonly<{ onDelete: () => void }>) {
    return (
        <BulkActionMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <BulkActionMenuContent>
                <Items onDelete={onDelete} />
            </BulkActionMenuContent>
        </BulkActionMenu>
    );
}

function PlainMenu({ onDelete }: Readonly<{ onDelete: () => void }>) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
                <Items onDelete={onDelete} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

async function render(element: React.ReactElement) {
    await act(async () => root.render(<I18nProvider i18n={i18n}>{element}</I18nProvider>));
}

// Base UI moves the focus and finishes popup transitions in animation frames.
async function settle() {
    for (let i = 0; i < 5; i++) {
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    }
}

const trigger = () => screenByRole('button', 'Actions');
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');

function screenByRole(role: string, name: string) {
    const element = [...document.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
        el => el.textContent?.trim() === name,
    );
    if (!element) throw new Error(`No ${role} named ${name}`);
    return element;
}

async function openMenuAndPress(item: string, user: ReturnType<typeof userEvent.setup>) {
    await user.click(trigger());
    await settle();
    await user.click(screenByRole('menuitem', item));
    await settle();
}

describe('DataTableBulkActionItem in a BulkActionMenu', () => {
    it.each(['Delete', 'Assign'])(
        'closes the menu when "%s" opens its dialog, and the dialog stays open',
        async item => {
            const user = userEvent.setup();
            await render(<BulkMenu onDelete={() => undefined} />);
            await openMenuAndPress(item, user);

            expect(dialog()).not.toBeNull();
            expect(menu()?.hasAttribute('data-open')).toBe(false);
            expect(menu()?.hasAttribute('inert')).toBe(true);
            expect(trigger().getAttribute('aria-expanded')).toBe('false');
        },
    );

    it('closes only the dialog on Escape and returns the focus to the trigger', async () => {
        const user = userEvent.setup();
        await render(<BulkMenu onDelete={() => undefined} />);
        await openMenuAndPress('Assign', user);
        expect(dialog()?.contains(document.activeElement)).toBe(true);

        await user.keyboard('{Escape}');
        await settle();

        expect(dialog()).toBeNull();
        expect(menu()?.hasAttribute('data-open')).toBe(false);
        expect(document.activeElement).toBe(trigger());
    });

    it('moves the focus into the dialog when the item is pressed with the keyboard', async () => {
        const user = userEvent.setup();
        await render(<BulkMenu onDelete={() => undefined} />);
        trigger().focus();
        await user.keyboard('{Enter}');
        await settle();
        expect(document.activeElement?.textContent).toBe('Delete');

        await user.keyboard('{Enter}');
        await settle();

        expect(dialog()?.contains(document.activeElement)).toBe(true);
        await user.keyboard('{Escape}');
        await settle();
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(trigger());
    });

    it('runs the action when the confirm dialog is confirmed', async () => {
        const user = userEvent.setup();
        const onDelete = vi.fn();
        await render(<BulkMenu onDelete={onDelete} />);
        await openMenuAndPress('Delete', user);

        await user.click(
            [...dialog()!.querySelectorAll('button')].find(button => button.textContent === 'Delete')!,
        );
        await settle();

        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(dialog()).toBeNull();
    });

    it('opens the menu again after a dialog has closed', async () => {
        const user = userEvent.setup();
        await render(<BulkMenu onDelete={() => undefined} />);
        await openMenuAndPress('Assign', user);
        await user.keyboard('{Escape}');
        await settle();

        await user.click(trigger());
        await settle();

        expect(menu()?.hasAttribute('data-open')).toBe(true);
        expect(menu()?.hasAttribute('inert')).toBe(false);
    });
});

describe('DataTableBulkActionItem outside a BulkActionMenu', () => {
    it('keeps the menu open so its confirm dialog stays mounted', async () => {
        const user = userEvent.setup();
        await render(<PlainMenu onDelete={() => undefined} />);
        await openMenuAndPress('Delete', user);

        expect(dialog()).not.toBeNull();
        expect(menu()?.hasAttribute('data-open')).toBe(true);
    });
});
