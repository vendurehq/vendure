import { Button } from '@/vdb/components/ui/button.js';
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
} from '@/vdb/components/ui/sheet.js';
import { Trans } from '@lingui/react/macro';
import { VariablesOf } from 'gql.tada';
import { FlaskConical } from 'lucide-react';
import { useState } from 'react';

import { testShippingMethodDocument } from '../shipping-methods.graphql.js';

import { ShippingTestScope } from './shipping-test-scope.js';
import { TestSingleShippingMethod } from './test-single-shipping-method.js';

interface TestSingleShippingMethodDialogProps {
    checker?: VariablesOf<typeof testShippingMethodDocument>['input']['checker'];
    calculator?: VariablesOf<typeof testShippingMethodDocument>['input']['calculator'];
    /** The Store the test starts in: the Store that owns the shipping method, if one does. */
    ownerStoreId?: string;
}

export function TestSingleShippingMethodSheet({
    checker,
    calculator,
    ownerStoreId,
}: Readonly<TestSingleShippingMethodDialogProps>) {
    const [open, setOpen] = useState(false);

    return (
        <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger render={<Button variant="secondary" />}>
                <FlaskConical />
                <Trans>Test</Trans>
            </SheetTrigger>
            <SheetContent size="xl">
                <SheetHeader>
                    <SheetTitle>
                        <Trans>Test Shipping Method</Trans>
                    </SheetTitle>
                    <SheetDescription>
                        <Trans>
                            Test this shipping method by simulating an order to see if it's eligible and what
                            the shipping cost would be.
                        </Trans>
                    </SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-4">
                    {checker && calculator ? (
                        <ShippingTestScope defaultStoreId={ownerStoreId}>
                            <TestSingleShippingMethod checker={checker} calculator={calculator} />
                        </ShippingTestScope>
                    ) : null}
                </div>
            </SheetContent>
        </Sheet>
    );
}
