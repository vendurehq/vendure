import { Trans } from '@lingui/react/macro';

import { RoleOwnerPicker } from '../../routes/_authenticated/_roles/components/role-owner-picker.js';

import { NewEntityOwner } from './use-new-entity-owner.js';

/**
 * Picks the owner of a new record, from the owner kinds the record can have. Until a Store or
 * Seller is picked, the page can't create the record, and a note below the picker says so.
 */
export function NewEntityOwnerPicker({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const pending = newOwner.isComplete ? undefined : newOwner.owner?.kind;
    return (
        <div className="flex flex-col gap-2">
            <RoleOwnerPicker
                owner={newOwner.owner}
                kinds={newOwner.kinds}
                onKindChange={newOwner.setOwnerKind}
                onChange={newOwner.setOwner}
            />
            {pending && (
                <p className="text-sm text-muted-foreground" data-testid="new-entity-owner-note">
                    {pending === 'SELLER' ? (
                        <Trans>Pick a Seller to create this for.</Trans>
                    ) : (
                        <Trans>Pick a Store to create this in.</Trans>
                    )}
                </p>
            )}
        </div>
    );
}
