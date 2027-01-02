import { Trans, useLingui } from '@lingui/react/macro';
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Label,
    toast,
    useMutation,
    useScopedApi,
    type VariablesOf,
} from '@vendure/dashboard';
import { SendIcon } from 'lucide-react';
import { useState } from 'react';

import { sendTestEmailMutation } from '../email.graphql';

const LAST_RECIPIENT_KEY = 'vendure-email-test-recipient';

export type SendTestEmailInput = Omit<VariablesOf<typeof sendTestEmailMutation>['input'], 'to'>;

/**
 * A "Send test" button with a dialog that sends the email, with the unsaved text, to one address,
 * so that it can be checked in real email clients.
 */
export function SendTestEmailButton({
    input,
    label,
    disabled,
}: Readonly<{ input: SendTestEmailInput; label: string; disabled?: boolean }>) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
                <SendIcon />
                <Trans>Send test</Trans>
            </Button>
            {open ? <SendTestEmailDialog input={input} label={label} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

function SendTestEmailDialog({
    input,
    label,
    onClose,
}: Readonly<{ input: SendTestEmailInput; label: string; onClose: () => void }>) {
    const { t } = useLingui();
    const api = useScopedApi();
    const [to, setTo] = useState(() => window.localStorage.getItem(LAST_RECIPIENT_KEY) ?? '');
    const send = useMutation({
        mutationFn: () => api.mutate(sendTestEmailMutation, { input: { ...input, to: to.trim() } }),
        onSuccess: result => {
            window.localStorage.setItem(LAST_RECIPIENT_KEY, to.trim());
            toast.success(t`Test email queued for ${result.sendTestEmail.recipient}`);
            onClose();
        },
        onError: (err: any) => toast.error(err?.message ?? t`Could not send the test email`),
    });
    const submit = () => {
        if (to.trim() && !send.isPending) {
            send.mutate();
        }
    };
    return (
        <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Send a test of "{label}"</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Sends this email, with your unsaved text, to one address through the configured
                            email transport, so that you can check it in email clients. It uses the same data
                            as the preview and has "[Test]" in the subject.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-1.5"
                    onSubmit={e => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <Label htmlFor="email-test-recipient">
                        <Trans>Send to</Trans>
                    </Label>
                    <Input
                        id="email-test-recipient"
                        type="email"
                        autoFocus
                        placeholder="you@example.com"
                        value={to}
                        onChange={e => setTo(e.target.value)}
                    />
                </form>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button type="button" disabled={!to.trim() || send.isPending} onClick={submit}>
                        {send.isPending ? <Trans>Sending…</Trans> : <Trans>Send test</Trans>}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
