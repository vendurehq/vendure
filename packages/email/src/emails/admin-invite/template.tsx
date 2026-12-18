import {
    EmailButton,
    EmailLayout,
    EmailMutedText,
    EmailSection,
    EmailText,
    EmailTitle,
} from '../../components/blocks';
import { EmailBranding } from '../../components/branding';
import { urlWithToken } from '../../components/formatting';
import { emailButtonContent } from '../../components/labels';
import { useEmailContent } from '../../template/email-content';
import { defineEmailTemplate } from '../../template/email-template';

export interface AdminInviteProps {
    /** Global template variable: the Dashboard accept-invite page. */
    adminInviteUrl?: string;
    inviteToken: string;
    firstName?: string;
    /** The name of the administrator who sent the invite, if one did. */
    invitedByName?: string;
    /** How long the link works, e.g. "7 days". */
    inviteLinkLifetime: string;
    branding?: EmailBranding;
}

export const AdminInviteTemplate = defineEmailTemplate<AdminInviteProps>({
    content: {
        subject: { label: 'Subject', default: "You've been invited as an administrator" },
        preview: {
            label: 'Inbox preview text',
            default: 'Choose a password to set up your administrator account',
        },
        title: { label: 'Title', default: "You've been invited" },
        intro: {
            label: 'Introduction',
            default:
                'You have been added as an administrator. Choose a password to finish setting up your account.',
            multiline: true,
        },
        buttonLabel: { label: 'Button label', default: 'Accept invite' },
        note: {
            label: 'Note',
            default:
                "The link works once and expires in {{ inviteLinkLifetime }}. If you weren't expecting this email, you can ignore it.",
            multiline: true,
        },
        ...emailButtonContent,
    },
    variables: {
        firstName: { label: 'First name', value: ({ firstName }) => firstName },
        invitedByName: { label: 'Invited by', value: ({ invitedByName }) => invitedByName },
        inviteLinkLifetime: { label: 'Link lifetime', value: ({ inviteLinkLifetime }) => inviteLinkLifetime },
    },
    body: ({ adminInviteUrl, inviteToken, branding }) => {
        const content = useEmailContent();
        return (
            <EmailLayout title={content.title} preview={content.preview} branding={branding}>
                <EmailSection>
                    <EmailTitle>{content.title}</EmailTitle>
                    <EmailText>{content.intro}</EmailText>
                    <EmailButton href={urlWithToken(adminInviteUrl, inviteToken)} fallbackLink>
                        {content.buttonLabel}
                    </EmailButton>
                    <EmailMutedText>{content.note}</EmailMutedText>
                </EmailSection>
            </EmailLayout>
        );
    },
});
