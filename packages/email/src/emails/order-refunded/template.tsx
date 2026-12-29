import {
    EmailLayout,
    EmailMutedText,
    EmailSection,
    EmailText,
    EmailTitle,
    emailTheme,
    Money,
} from '../../components/blocks';
import { EmailBranding } from '../../components/branding';
import { formatMoney } from '../../components/formatting';
import { EmailExtensionRows, EmailOrder } from '../../components/order-blocks';
import { orderVariables } from '../../components/order-variables';
import { emailDetails } from '../../email-extension';
import { useEmailContent } from '../../template/email-content';
import { defineEmailTemplate } from '../../template/email-template';

export interface EmailRefund {
    total: number;
    method?: string | null;
    reason?: string | null;
    /**
     * The code of the `RefundDestinationStrategy`. Not set for a refund to the original payment
     * method. The code is not text for customers.
     */
    destination?: string | null;
}

export interface OrderRefundedProps {
    order: EmailOrder;
    refund: EmailRefund;
    branding?: EmailBranding;
}

export const OrderRefundedTemplate = defineEmailTemplate<OrderRefundedProps>({
    content: {
        subject: { label: 'Subject', default: 'Refund for your order #{{ orderCode }}' },
        preview: { label: 'Inbox preview text', default: 'A refund for order {{ orderCode }} is on its way' },
        title: { label: 'Title', default: 'We have issued a refund' },
        intro: {
            label: 'Introduction',
            default: 'We have refunded part or all of order {{ orderCode }}.',
            multiline: true,
        },
        amountLabel: { label: 'Amount label', default: 'Refund amount' },
        note: {
            label: 'Note (original payment method)',
            default:
                'The refund goes to your original payment method. Your bank or payment provider decides when the money arrives.',
            multiline: true,
        },
        // The description of a RefundDestinationStrategy is written for administrators, for example
        // "Refund as store credit", so the default text does not use it.
        destinationNote: {
            label: 'Note (other refund destination)',
            default:
                'You receive this refund in a different way than you paid. If you have questions about it, contact us.',
            multiline: true,
        },
    },
    variables: {
        ...orderVariables<OrderRefundedProps>(),
        refundAmount: {
            label: 'Refund amount',
            value: ({ order, refund }, { languageCode, moneyPrecision }) =>
                formatMoney(refund.total, order.currencyCode, languageCode, moneyPrecision),
        },
        refundReason: { label: 'Refund reason', value: ({ refund }) => refund.reason },
        paymentMethod: { label: 'Payment method', value: ({ refund }) => refund.method },
    },
    body: ({ order, refund, branding }) => {
        const content = useEmailContent();
        return (
            <EmailLayout title={content.title} preview={content.preview} branding={branding}>
                <EmailSection>
                    <EmailTitle>{content.title}</EmailTitle>
                    <EmailText>{content.intro}</EmailText>
                </EmailSection>
                <EmailSection variant="muted">
                    <EmailMutedText>{content.amountLabel}</EmailMutedText>
                    <EmailText
                        style={{
                            margin: 0,
                            fontSize: '28px',
                            lineHeight: '36px',
                            fontWeight: 600,
                            color: emailTheme.heading,
                        }}
                    >
                        <Money value={refund.total} currencyCode={order.currencyCode} />
                    </EmailText>
                    {refund.reason ? (
                        <EmailText style={{ margin: '8px 0 0', fontSize: '14px' }}>{refund.reason}</EmailText>
                    ) : null}
                </EmailSection>
                <EmailExtensionRows extensionPoint={emailDetails} />
                <EmailSection>
                    <EmailText style={{ margin: '16px 0 0' }}>
                        {refund.destination ? content.destinationNote : content.note}
                    </EmailText>
                </EmailSection>
            </EmailLayout>
        );
    },
});
