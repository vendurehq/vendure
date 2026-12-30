import { OrderType } from '@vendure/common/lib/generated-types';
import { LanguageCode, PaymentMethodHandler } from '@vendure/core';

import { MyConnectSdk } from '../payment/mv-connect-sdk';

const sdk = new MyConnectSdk({ apiKey: 'MY_API_KEY' });

export const multivendorPaymentMethodHandler = new PaymentMethodHandler({
    code: 'mv-connect-payment-method',
    description: [
        {
            languageCode: LanguageCode.en,
            value: 'Multivendor Payment Provider',
        },
    ],
    args: {},
    createPayment: async (ctx, order, amount, args, metadata) => {
        if (order.type === OrderType.Seller) {
            try {
                // Create a Transfer payment to the Seller's account. The marketplace keeps its fee.
                const platformFee = Math.round((amount * metadata.platformFeePercent) / 100);
                const result = await sdk.createTransfer({
                    amount: amount - platformFee,
                    currency: order.currencyCode,
                    connectedAccountId: metadata.connectedAccountId,
                    transfer_group: metadata.transfer_group,
                });
                return {
                    amount,
                    state: 'Settled' as const,
                    transactionId: result.transactionId,
                    metadata: { ...metadata, platformFee },
                };
            } catch (err: any) {
                return {
                    amount,
                    state: 'Declined' as const,
                    metadata: {
                        errorMessage: err.message,
                    },
                };
            }
        } else {
            try {
                // Create a payment to the platform's account,
                // and set the `transfer_group` option to later link
                // with the Seller transfers after the Seller orders
                // have been created.
                const result = await sdk.createPayment({
                    amount,
                    currency: order.currencyCode,
                    transfer_group: order.code,
                });
                return {
                    amount,
                    state: 'Settled' as const,
                    transactionId: result.transactionId,
                    metadata: {
                        transfer_group: order.code,
                    },
                };
            } catch (err: any) {
                return {
                    amount,
                    state: 'Declined' as const,
                    metadata: {
                        errorMessage: err.message,
                    },
                };
            }
        }
    },
    settlePayment: async (ctx, order, payment, args) => {
        return { success: true };
    },
    createRefund: async (ctx, input, amount, order, payment) => {
        // The customer paid the platform, so the platform returns the money ...
        const result = await sdk.createRefund({ amount, transfer_group: payment.metadata.transfer_group });
        if (order.type === OrderType.Seller) {
            // ... and takes the Seller's share of it back. It gives up its fee on the refunded amount.
            const platformFee = Math.round((amount * payment.metadata.platformFeePercent) / 100);
            await sdk.reverseTransfer({
                amount: amount - platformFee,
                transactionId: payment.transactionId,
            });
        }
        return { state: 'Settled' as const, transactionId: result.transactionId };
    },
});
