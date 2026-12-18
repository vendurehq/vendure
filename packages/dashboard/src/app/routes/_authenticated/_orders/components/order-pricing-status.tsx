import { Alert, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Trans } from '@lingui/react/macro';
import { TriangleAlert } from 'lucide-react';

import { Order } from '../utils/order-types.js';
import { getPricingProblemTarget } from '../utils/order-utils.js';

export interface OrderPricingStatusProps {
    order: Pick<Order, 'pricingStatus' | 'pricingProblems' | 'lines' | 'shippingLines'>;
}

/**
 * Whether `OrderPricingStatus` shows anything for the Order: its prices are an estimate, or the last
 * pricing run had problems.
 */
export function hasPricingStatus(order: Pick<Order, 'pricingStatus' | 'pricingProblems'>): boolean {
    return order.pricingStatus === 'ESTIMATE' || order.pricingProblems.length > 0;
}

/**
 * Warns when the prices of the Order are an estimate, or when the last pricing run had problems.
 * Shows nothing for final prices without problems.
 */
export function OrderPricingStatus({ order }: Readonly<OrderPricingStatusProps>) {
    const isEstimate = order.pricingStatus === 'ESTIMATE';
    const problems = order.pricingProblems;
    if (!hasPricingStatus(order)) {
        return null;
    }
    return (
        <Alert data-testid="order-pricing-status">
            <TriangleAlert className="stroke-warning" />
            <AlertTitle>
                {isEstimate ? <Trans>The prices are an estimate</Trans> : <Trans>Pricing problems</Trans>}
            </AlertTitle>
            <AlertDescription>
                {isEstimate && (
                    <p>
                        <Trans>The prices of this order may still change.</Trans>
                    </p>
                )}
                <PricingProblemList order={order} problems={problems} />
            </AlertDescription>
        </Alert>
    );
}

export interface PricingProblemListProps {
    order: Parameters<typeof getPricingProblemTarget>[0];
    problems: ReadonlyArray<{
        code: string;
        message: string;
        orderLineId?: string | null;
        shippingLineId?: string | null;
    }>;
}

/**
 * Lists the problems of a pricing run. Each problem names its line or shipping line, when the
 * Order has it.
 */
export function PricingProblemList({ order, problems }: Readonly<PricingProblemListProps>) {
    if (problems.length === 0) {
        return null;
    }
    return (
        <ul className="list-disc pl-4">
            {problems.map((problem, index) => {
                const target = getPricingProblemTarget(order, problem);
                const message = problem.message;
                return (
                    <li key={`${problem.code}-${index}`}>
                        {target ? (
                            <Trans>
                                {target}: {message}
                            </Trans>
                        ) : (
                            message
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
