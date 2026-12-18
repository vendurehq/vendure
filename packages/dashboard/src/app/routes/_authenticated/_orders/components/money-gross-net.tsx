import { Money } from '@/vdb/components/data-display/money.js';
import { Trans } from '@lingui/react/macro';

export interface MoneyGrossNetProps {
    priceWithTax: number;
    price: number;
    currencyCode: string;
}

const priceRow = 'flex flex-wrap items-baseline justify-end gap-x-1';

export function MoneyGrossNet({ priceWithTax, price, currencyCode }: Readonly<MoneyGrossNetProps>) {
    const gross = <Money value={priceWithTax} currency={currencyCode} />;
    if (priceWithTax === price) {
        return <div className="text-end">{gross}</div>;
    }

    // Let the two price columns share the space left by the product and quantity columns.
    return (
        <div className="ms-auto flex w-max min-w-min max-w-[calc(50cqw-19rem)] flex-col gap-1">
            <div className={priceRow}>
                <span className="text-xs font-normal text-muted-foreground">
                    <Trans>Inc. Tax</Trans>
                </span>{' '}
                {gross}
            </div>
            <div className={`${priceRow} text-xs font-normal text-muted-foreground`}>
                <span>
                    <Trans>Ex. Tax</Trans>
                </span>{' '}
                <Money value={price} currency={currencyCode} />
            </div>
        </div>
    );
}
