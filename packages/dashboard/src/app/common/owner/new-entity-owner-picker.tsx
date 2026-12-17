import { RoleOwnerPicker } from '../../routes/_authenticated/_roles/components/role-owner-picker.js';

import { NewEntityOwner } from './use-new-entity-owner.js';

/** Picks the owner of a new record, from the owner kinds the record can have. */
export function NewEntityOwnerPicker({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    return (
        <RoleOwnerPicker
            owner={newOwner.owner}
            kinds={newOwner.kinds}
            onKindChange={newOwner.setOwnerKind}
            onChange={newOwner.setOwner}
        />
    );
}
