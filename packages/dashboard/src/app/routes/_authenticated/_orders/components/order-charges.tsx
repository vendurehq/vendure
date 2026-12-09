import { Money } from '@/vdb/components/data-display/money.js';
import { Trans } from '@lingui/react/macro';

export interface OrderChargesProps {
    charges?: ReadonlyArray<{ description: string; amountWithTax: number }> | null;
    currencyCode: string;
}

/**
 * The charges of an OrderLine, such as a deposit or an eco fee. They are part of the sub total, so
 * they are listed as details of the line.
 */
export function OrderCharges({ charges, currencyCode }: Readonly<OrderChargesProps>) {
    if (!charges?.length) {
        return null;
    }
    return (
        <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground" data-testid="order-charges">
            {charges.map((charge, index) => {
                const description = charge.description;
                return (
                    <li key={`${description}-${index}`}>
                        <Trans>
                            Charge: {description} (
                            <Money value={charge.amountWithTax} currency={currencyCode} />)
                        </Trans>
                    </li>
                );
            })}
        </ul>
    );
}
