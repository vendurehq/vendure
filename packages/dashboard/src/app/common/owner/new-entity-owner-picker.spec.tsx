import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: ({ message }: { message?: string }) => message ?? null }));
vi.mock('../../routes/_authenticated/_roles/components/role-owner-picker.js', () => ({
    RoleOwnerPicker: () => null,
}));

import { NewEntityOwnerPicker } from './new-entity-owner-picker.js';
import type { NewEntityOwner } from './use-new-entity-owner.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function noteOf(newOwner: Partial<NewEntityOwner>) {
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(<NewEntityOwnerPicker newOwner={newOwner as NewEntityOwner} />));
    const note = container.querySelector('[data-testid="new-entity-owner-note"]')?.textContent;
    act(() => root.unmount());
    return note;
}

// OSS-2005 — the page says why it can't create the record yet
describe('NewEntityOwnerPicker', () => {
    it.each([
        ['STORE', 'Pick a Store to create this in.'],
        ['SELLER', 'Pick a Seller to create this for.'],
    ] as const)('asks for the %s while none is picked', (kind, note) => {
        expect(noteOf({ owner: { kind }, isComplete: false, canPickOwner: true })).toBe(note);
    });

    it('says nothing once the owner is picked', () => {
        expect(
            noteOf({ owner: { kind: 'STORE', storeId: '2' }, isComplete: true, canPickOwner: true }),
        ).toBeUndefined();
    });

    // A deleted Store in the link, or one the role assignments don't cover
    it("says when the page's Store isn't available, with or without a picker", () => {
        const refused = { owner: { kind: 'STORE', storeId: '7' }, isComplete: false, pageScopeRefused: true };
        expect(noteOf({ ...refused, canPickOwner: true } as Partial<NewEntityOwner>)).toBe(
            "That Store isn't available. Pick another Store.",
        );
        expect(noteOf({ ...refused, canPickOwner: false } as Partial<NewEntityOwner>)).toBe(
            "That Store isn't available. Pick another Store.",
        );
    });
});
