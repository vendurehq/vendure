import { Button } from '@/vdb/components/ui/button.js';
import { Trans } from '@lingui/react/macro';
import { DialogClose, DialogContent as UiDialogContent } from '@vendure-io/ui/components/atoms/dialog';
import { XIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

export {
    Dialog,
    DialogClose,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogOverlay,
    DialogPortal,
    DialogTitle,
    DialogTrigger,
} from '@vendure-io/ui/components/atoms/dialog';

export function DialogContent({
    children,
    showCloseButton = true,
    ...props
}: ComponentProps<typeof UiDialogContent>) {
    return (
        <UiDialogContent {...props} showCloseButton={false}>
            {children}
            {showCloseButton && (
                <DialogClose
                    data-slot="dialog-close"
                    render={<Button variant="ghost" className="absolute top-4 right-4" size="icon-sm" />}
                >
                    <XIcon />
                    <span className="sr-only"><Trans>Close</Trans></span>
                </DialogClose>
            )}
        </UiDialogContent>
    );
}
