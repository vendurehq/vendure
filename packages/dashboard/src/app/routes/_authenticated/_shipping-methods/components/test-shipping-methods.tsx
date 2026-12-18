import { Accordion } from '@/vdb/components/ui/accordion.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';

import { testEligibleShippingMethodsDocument } from '../shipping-methods.graphql.js';

import { TestAddressForm } from './test-address-form.js';
import { TestOrderBuilder } from './test-order-builder.js';
import { TestShippingMethodsResult } from './test-shipping-methods-result.js';
import { useShippingMethodTestState } from './use-shipping-method-test-state.js';

/** Tests every shipping method. Render it in a {@link ShippingTestScope}, whose Store it tests in. */
export function TestShippingMethods() {
    const scopedApi = useScopedApi();
    const scopeQueryKey = useLocalScope()?.queryKey;
    const {
        testAddress,
        testOrderLines,
        testDataUpdated,
        hasTestedOnce,
        expandedAccordions,
        setExpandedAccordions,
        allTestDataPresent,
        handleAddressChange,
        handleOrderLinesChange,
        markTestRun,
    } = useShippingMethodTestState();

    const { data, isLoading, refetch } = useQuery({
        queryKey: ['testEligibleShippingMethods', scopeQueryKey, testAddress, testOrderLines],
        queryFn: async () => {
            if (!testAddress || !testOrderLines.length) {
                return { testEligibleShippingMethods: [] };
            }
            return scopedApi.query(testEligibleShippingMethodsDocument, {
                input: {
                    shippingAddress: testAddress,
                    lines: testOrderLines.map(l => ({
                        productVariantId: l.id,
                        quantity: l.quantity,
                    })),
                },
            });
        },
        enabled: false,
    });

    const testResult = data?.testEligibleShippingMethods || [];

    const runTest = () => {
        if (allTestDataPresent) {
            markTestRun();
            refetch();
        }
    };

    return (
        <div className="space-y-6 overflow-y-auto max-h-[calc(100vh-200px)] px-4">
            <Accordion value={expandedAccordions} onValueChange={setExpandedAccordions} className="w-full">
                <TestOrderBuilder onOrderLinesChange={handleOrderLinesChange} />
                <TestAddressForm onAddressChange={handleAddressChange} />
            </Accordion>

            <TestShippingMethodsResult
                testResult={testResult}
                okToRun={allTestDataPresent}
                testDataUpdated={testDataUpdated}
                hasTestedOnce={hasTestedOnce}
                onRunTest={runTest}
                loading={isLoading}
            />
        </div>
    );
}
