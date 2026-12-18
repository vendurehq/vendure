import { Trans } from '@lingui/react/macro';
import { useBlocker } from '@tanstack/react-router';
import { UseFormReturn } from 'react-hook-form';

import { Button } from '../ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '../ui/dialog.js';

export interface NavigationConfirmationProps {
    /**
     * Blocks navigation while the form is dirty.
     */
    form?: UseFormReturn<any>;
    /**
     * Blocks navigation while true, for unsaved changes that are not held in a form.
     *
     * @since 4.0.0
     */
    dirty?: boolean;
    /**
     * Lets a navigation through when it changes only the search params of the current page,
     * such as a page or sort change of a list.
     *
     * @since 4.0.0
     */
    allowSearchChanges?: boolean;
}

/**
 * Navigation confirmation dialog that blocks navigation when the form is dirty, or while `dirty` is true.
 */
export function NavigationConfirmation(props: Readonly<NavigationConfirmationProps>) {
    const isDirty = () => !!props.form?.formState.isDirty || !!props.dirty;
    const { proceed, reset, status } = useBlocker({
        shouldBlockFn: args => {
            if (props.allowSearchChanges && args.current.pathname === args.next.pathname) {
                return false;
            }
            // When a new entity is being created, we don't want to block navigation
            // to the newly-created entity page.
            const isNavigatingToNewlyCreatedEntity =
                args.current.fullPath === args.next.fullPath &&
                args.current.params.id === 'new' &&
                args.next.params.id !== 'new';
            if (isNavigatingToNewlyCreatedEntity) {
                return false;
            }
            return isDirty();
        },
        withResolver: true,
        enableBeforeUnload: isDirty,
    });
    return (
        <Dialog open={status === 'blocked'} onOpenChange={reset}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Confirm navigation</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Are you sure you want to navigate away from this page? Any unsaved changes will be
                            lost.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" onClick={reset}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button type="button" onClick={proceed}>
                        <Trans>Confirm</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
