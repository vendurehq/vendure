import { Alert, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { AlertTriangle, CheckCircle } from 'lucide-react';

import {
    DraftCompletionBlocker,
    DraftCompletionState,
    getDraftCompletionBlocker,
} from '../utils/order-utils.js';

export type DraftOrderStatusProps = Readonly<DraftCompletionState>;

export function DraftOrderStatus(props: DraftOrderStatusProps) {
    const { t } = useLingui();
    const blocker = getDraftCompletionBlocker(props);
    const isCompleteDraftDisabled = blocker !== undefined;
    const reasons: Record<DraftCompletionBlocker, string> = {
        customer: t`Select a customer to continue`,
        lines: t`Add at least one item to the order`,
        shipping: t`Set a shipping address and select a shipping method`,
        state: t`Only draft orders can be completed`,
        estimate: t`The order can't be completed while its prices are an estimate`,
    };
    const completeDraftDisabledReason = blocker ? reasons[blocker] : null;

    const Icon = isCompleteDraftDisabled ? AlertTriangle : CheckCircle;
    const title = isCompleteDraftDisabled ? (
        <Trans>Order draft isn't ready to be completed</Trans>
    ) : (
        <Trans>Order draft is ready to be completed</Trans>
    );

    return (
        <Alert variant={isCompleteDraftDisabled ? 'destructive' : 'default'}>
            <Icon className={isCompleteDraftDisabled ? '' : 'stroke-success'} />
            <AlertTitle className={isCompleteDraftDisabled ? '' : 'text-success'}>{title}</AlertTitle>
            {completeDraftDisabledReason ? (
                <AlertDescription>{completeDraftDisabledReason}</AlertDescription>
            ) : null}
        </Alert>
    );
}
