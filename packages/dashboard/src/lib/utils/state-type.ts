import { defineStateEntries } from '@/vdb/components/ui/status-badge.js';
import { BanknoteIcon, CircleSlashIcon, ClockIcon, TruckIcon } from 'lucide-react';
import { createElement } from 'react';

/**
 * The order-domain state dictionary. Covers order, payment and fulfillment
 * states, which all share Vendure's order-process state vocabulary. Custom
 * process states that are not listed here fall back to `neutral` via
 * `toneFor` (see `defineStateEntries`).
 *
 * Tone rationale (see design-system state dictionary):
 * - states before payment and the shipping states stay `neutral`, so a list does not
 *   create constant visual noise
 * - an authorized payment waits for the admin to settle it → `warning` with a clock
 *   (`PaymentAuthorized`, and `Authorized` on the payment)
 * - the money is received → `info` with a banknote (`PaymentSettled`, and `Settled` on
 *   the payment)
 * - the order reached the customer (Delivered) → `success`
 * - the order needs attention (Modifying / ArrangingAdditionalPayment / Pending) → `warning`
 * - user/terminal cancellation → `neutral` (a cancelled order is an outcome,
 *   not a failure)
 * - hard failure (Declined / Error) → `critical`
 *
 * An `icon` replaces the tone's own icon where the shape says more: the truck for the
 * shipping states, the slashed circle for Cancelled. Read it with `iconFor` and pass it
 * to StatusBadge's `icon`.
 */
export const orderStateDictionary = defineStateEntries({
    Created: { tone: 'neutral', defaultLabel: 'Created' },
    Draft: { tone: 'neutral', defaultLabel: 'Draft' },
    AddingItems: { tone: 'neutral', defaultLabel: 'Adding items' },
    ArrangingPayment: { tone: 'neutral', defaultLabel: 'Arranging payment' },
    PaymentAuthorized: {
        tone: 'warning',
        defaultLabel: 'Payment authorized',
        icon: createElement(ClockIcon),
    },
    PaymentSettled: { tone: 'info', defaultLabel: 'Payment settled', icon: createElement(BanknoteIcon) },
    PartiallyShipped: { tone: 'neutral', defaultLabel: 'Partially shipped', icon: createElement(TruckIcon) },
    Shipped: { tone: 'neutral', defaultLabel: 'Shipped', icon: createElement(TruckIcon) },
    PartiallyDelivered: {
        tone: 'neutral',
        defaultLabel: 'Partially delivered',
        icon: createElement(TruckIcon),
    },
    Delivered: { tone: 'success', defaultLabel: 'Delivered' },
    Modifying: { tone: 'warning', defaultLabel: 'Modifying' },
    ArrangingAdditionalPayment: { tone: 'warning', defaultLabel: 'Arranging additional payment' },
    Cancelled: { tone: 'neutral', defaultLabel: 'Cancelled', icon: createElement(CircleSlashIcon) },
    Authorized: { tone: 'warning', defaultLabel: 'Authorized', icon: createElement(ClockIcon) },
    Settled: { tone: 'info', defaultLabel: 'Settled', icon: createElement(BanknoteIcon) },
    Declined: { tone: 'critical', defaultLabel: 'Declined' },
    Error: { tone: 'critical', defaultLabel: 'Error' },
    Pending: { tone: 'warning', defaultLabel: 'Pending' },
    Completed: { tone: 'neutral', defaultLabel: 'Completed' },
});

/**
 * Target states whose transition irreversibly cancels an order, payment or
 * fulfillment. Destructive styling keys on this action semantics rather than the
 * target state's tone: `Cancelled` is a neutral *outcome* as a state, but
 * *transitioning* to it is a destructive, irreversible action.
 */
const destructiveTransitionTargets = new Set(['Cancelled']);

/**
 * Whether transitioning to the given state is a destructive (irreversible loss)
 * action. Used to drive the red menu-item styling in the state-transition
 * dropdown and to exclude such states from the "suggested state" treatment in
 * the order-process dialog.
 */
export function isDestructiveTransition(targetState: string): boolean {
    return destructiveTransitionTargets.has(targetState);
}
