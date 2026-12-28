import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans } from '@lingui/react/macro';

/**
 * @description
 * The props of {@link BaseDataOwnerNotice}.
 *
 * @docsCategory components
 * @docsPage BaseDataOwnerNotice
 * @since 4.0.0
 */
export interface BaseDataOwnerNoticeProps {
    /** The owner of the entity. Nothing is shown without one. */
    owner: RoleScope | null | undefined;
}

/**
 * @description
 * One line above read-only base data, which names the owner who may edit it. See
 * {@link useEditableBaseData}.
 *
 * @docsCategory components
 * @docsPage BaseDataOwnerNotice
 * @since 4.0.0
 */
export function BaseDataOwnerNotice({ owner }: Readonly<BaseDataOwnerNoticeProps>) {
    if (!owner) {
        return null;
    }
    const ownerLabel = <OwnerLabel owner={owner} globalLabel={<Trans>a global admin</Trans>} />;
    return (
        <p className="text-sm text-muted-foreground" data-testid="base-data-owner-notice">
            <Trans>Read-only here: only {ownerLabel} can edit this base data.</Trans>
        </p>
    );
}
