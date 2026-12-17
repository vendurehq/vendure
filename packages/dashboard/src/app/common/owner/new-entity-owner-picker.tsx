import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

import { RoleOwnerPicker } from '../../routes/_authenticated/_roles/components/role-owner-picker.js';

import { NewEntityOwner } from './use-new-entity-owner.js';

/**
 * Picks the owner of a new record, from the owner kinds the record can have. Until a Store or
 * Seller is picked, or while the page's Store isn't available, the page can't create the record,
 * and a note below the picker says so. Without a picker, it shows only that note.
 */
export function NewEntityOwnerPicker({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const pending = newOwner.isComplete ? undefined : newOwner.owner?.kind;
    let note: ReactNode = null;
    if (newOwner.pageScopeRefused) {
        note = <Trans>That Store isn't available. Pick another Store.</Trans>;
    } else if (pending === 'SELLER') {
        note = <Trans>Pick a Seller to create this for.</Trans>;
    } else if (pending) {
        note = <Trans>Pick a Store to create this in.</Trans>;
    }
    return (
        <div className="flex flex-col gap-2">
            {newOwner.canPickOwner && (
                <RoleOwnerPicker
                    owner={newOwner.owner}
                    kinds={newOwner.kinds}
                    onKindChange={newOwner.setOwnerKind}
                    onChange={newOwner.setOwner}
                />
            )}
            {note && (
                <p className="text-sm text-muted-foreground" data-testid="new-entity-owner-note">
                    {note}
                </p>
            )}
        </div>
    );
}
