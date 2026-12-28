import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Trans, useLingui } from '@lingui/react/macro';
import {
    SegmentedControl,
    SegmentedControlItem,
} from '@vendure-io/ui/components/molecules/segmented-control';
import { X } from 'lucide-react';
import { useState } from 'react';

import { VariantAvailability, type VariantAvailabilityProps } from './variant-availability.js';

/** The quantities the preview offers: a single unit, and one that a quantity price reaches. */
const QUANTITIES = [1, 10];

/**
 * What a buyer pays for the variant in each Market, and why they cannot buy it. Starts with a guest
 * who buys one unit.
 */
export function BuyerPreview(props: Readonly<Omit<VariantAvailabilityProps, 'buyer' | 'controls'>>) {
    const { t } = useLingui();
    const { hasPermissions } = usePermissions();
    const [customer, setCustomer] = useState<{ id: string; name: string }>();
    const [quantity, setQuantity] = useState(QUANTITIES[0]);
    return (
        <VariantAvailability
            {...props}
            buyer={{ customerId: customer?.id, quantity }}
            controls={
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span data-testid="buyer-preview-buyer">
                            <Trans>Buyer: {customer?.name ?? t`Guest`}</Trans>
                        </span>
                        {customer ? (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t`Preview for a guest`}
                                onClick={() => setCustomer(undefined)}
                            >
                                <X />
                            </Button>
                        ) : (
                            hasPermissions(['ReadCustomer']) && (
                                <CustomerSelector
                                    label={<Trans>Choose customer</Trans>}
                                    onSelect={selected =>
                                        setCustomer({ id: selected.id, name: getCustomerName(selected) })
                                    }
                                />
                            )
                        )}
                    </div>
                    <SegmentedControl
                        size="sm"
                        aria-label={t`Quantity`}
                        value={String(quantity)}
                        onValueChange={value => setQuantity(Number(value))}
                    >
                        {QUANTITIES.map(option => (
                            <SegmentedControlItem key={option} value={String(option)}>
                                <Trans>Qty {option}</Trans>
                            </SegmentedControlItem>
                        ))}
                    </SegmentedControl>
                </div>
            }
        />
    );
}
