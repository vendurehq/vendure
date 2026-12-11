import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent } from '@/vdb/components/ui/card.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { PasswordInput } from '@/vdb/components/ui/password-input.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql, VariablesOf } from '@/vdb/graphql/graphql.js';
import { cn } from '@/vdb/lib/utils.js';
import { z, zodResolver } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Loader2 } from 'lucide-react';
import * as React from 'react';
import { Controller, useForm } from 'react-hook-form';

import { useLoginExtensions } from '../../framework/extension-api/use-login-extensions.js';
import { LogoMark } from '../shared/logo-mark.js';
import { Field, FieldError } from '../ui/field.js';
import { Form } from '../ui/form.js';

const administratorInviteDocument = graphql(`
    query AdministratorInvite($token: String!) {
        administratorInvite(token: $token) {
            __typename
            ... on InvitedAdministrator {
                emailAddress
                firstName
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const acceptAdministratorInviteDocument = graphql(`
    mutation AcceptAdministratorInvite($token: String!, $password: String!) {
        acceptAdministratorInvite(token: $token, password: $password) {
            __typename
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                errorCode
                message
            }
            ... on PasswordValidationError {
                validationErrorMessage
            }
        }
    }
`);

export type AcceptInviteFormProps = Readonly<
    {
        token?: string;
        onSuccess?: (identifier: string, password: string) => void;
    } & React.ComponentProps<'div'>
>;

/**
 * @description
 * The page an invited administrator reaches from the invite email. Opening it only looks the invite
 * up: the token is used up when the administrator submits their password, so a link preview or a
 * mail scanner which opens the link does not break it.
 */
export function AcceptInviteForm({ className, token, onSuccess, ...props }: AcceptInviteFormProps) {
    const loginExtensions = useLoginExtensions();
    const { t } = useLingui();
    const [tokenError, setTokenError] = React.useState(false);
    // Once the invite is accepted its token no longer works, so the invite is not looked up again
    // and the page shows that it is signing in.
    const [accepted, setAccepted] = React.useState(false);

    const { data: inviteData, isPending: isLoadingInvite } = useQuery({
        queryKey: ['administratorInvite', token],
        queryFn: () => api.query(administratorInviteDocument, { token: token ?? '' }),
        enabled: !!token && !accepted,
        retry: false,
        staleTime: Infinity,
    });
    const invite = inviteData?.administratorInvite;
    const invitedAdministrator = invite?.__typename === 'InvitedAdministrator' ? invite : undefined;
    const firstName = invitedAdministrator?.firstName;

    const formSchema = React.useMemo(
        () =>
            z
                .object({
                    password: z.string().min(1),
                    confirmPassword: z.string().min(1),
                })
                .refine(data => data.password === data.confirmPassword, {
                    path: ['confirmPassword'],
                    message: t`Passwords do not match`,
                }),
        [t],
    );

    const form = useForm<z.infer<typeof formSchema>>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            password: '',
            confirmPassword: '',
        },
    });

    const { mutate: acceptInvite, isPending } = useMutation({
        mutationFn: (variables: VariablesOf<typeof acceptAdministratorInviteDocument>) =>
            api.mutate(acceptAdministratorInviteDocument, variables),
        onSuccess: (data, variables) => {
            const result = data.acceptAdministratorInvite;
            switch (result?.__typename) {
                case 'CurrentUser':
                    setAccepted(true);
                    onSuccess?.(result.identifier, variables.password);
                    break;
                case 'AdministratorInviteTokenInvalidError':
                case 'AdministratorInviteTokenExpiredError':
                    setTokenError(true);
                    break;
                case 'PasswordValidationError':
                    toast.error(result.validationErrorMessage, { id: 'accept-invite-error' });
                    break;
                default:
                    toast.error(result?.message ?? t`Something went wrong`, {
                        id: 'accept-invite-error',
                    });
            }
        },
        onError: error => {
            toast.error(error.message, { id: 'accept-invite-error' });
        },
    });

    const isLoading = !!token && isLoadingInvite && !accepted;
    const showSpinner = isLoading || accepted;
    const showTokenError = !showSpinner && (!token || tokenError || !invitedAdministrator);

    return (
        <div className={cn('flex flex-col items-center gap-6', className)} {...props}>
            {loginExtensions.logo ? (
                <loginExtensions.logo.component />
            ) : (
                <LogoMark className="text-brand h-8 w-auto" />
            )}
            <Card className="w-full">
                <CardContent>
                    {showSpinner && (
                        <div className="flex flex-col items-center gap-3 py-6">
                            <Loader2 className="animate-spin text-muted-foreground" />
                            {accepted && (
                                <p className="text-sm text-muted-foreground">
                                    <Trans>Your password is set. Signing you in…</Trans>
                                </p>
                            )}
                        </div>
                    )}
                    {showTokenError && (
                        <div className="flex flex-col items-center text-center gap-6">
                            <div className="flex flex-col items-center text-center gap-1">
                                <h1 className="text-2xl font-semibold tracking-tight">
                                    <Trans>This invite link is invalid or has expired</Trans>
                                </h1>
                                <p className="text-sm text-muted-foreground">
                                    <Trans>
                                        Invite links work once and expire after a while. Ask the administrator
                                        who invited you to send a new one.
                                    </Trans>
                                </p>
                            </div>
                            <Button variant="secondary" className="w-full" render={<Link to="/login" />}>
                                <Trans>Back to sign in</Trans>
                            </Button>
                        </div>
                    )}
                    {!showSpinner && !showTokenError && (
                        <Form {...form}>
                            <form
                                className="flex flex-col items-center gap-6"
                                onSubmit={form.handleSubmit(data =>
                                    acceptInvite({ token: token ?? '', password: data.password }),
                                )}
                            >
                                <div className="flex flex-col items-center text-center gap-1">
                                    <h1 className="text-2xl font-semibold tracking-tight">
                                        <Trans>Set up your account</Trans>
                                    </h1>
                                    <p className="text-sm text-muted-foreground">
                                        {firstName ? (
                                            <Trans>
                                                Welcome, {firstName}. Choose a password to finish setting up
                                                your administrator account.
                                            </Trans>
                                        ) : (
                                            <Trans>
                                                Choose a password to finish setting up your administrator
                                                account.
                                            </Trans>
                                        )}
                                    </p>
                                </div>
                                <div className="grid gap-4 w-full">
                                    <div className="grid gap-2">
                                        <Label htmlFor="field-email-address">
                                            <Trans>Email address</Trans>
                                        </Label>
                                        <Input
                                            id="field-email-address"
                                            value={invitedAdministrator?.emailAddress ?? ''}
                                            readOnly
                                            disabled
                                        />
                                    </div>
                                    <Controller
                                        control={form.control}
                                        name="password"
                                        render={({ field, fieldState }) => (
                                            <Field data-invalid={fieldState.invalid || undefined}>
                                                <Label htmlFor="field-password">
                                                    <Trans>Password</Trans>
                                                </Label>
                                                <PasswordInput
                                                    {...field}
                                                    id="field-password"
                                                    autoComplete="new-password"
                                                    aria-invalid={fieldState.invalid || undefined}
                                                />
                                                {fieldState.invalid && (
                                                    <FieldError errors={[fieldState.error]} />
                                                )}
                                            </Field>
                                        )}
                                    />
                                    <Controller
                                        control={form.control}
                                        name="confirmPassword"
                                        render={({ field, fieldState }) => (
                                            <Field data-invalid={fieldState.invalid || undefined}>
                                                <Label htmlFor="field-confirm-password">
                                                    <Trans>Confirm password</Trans>
                                                </Label>
                                                <PasswordInput
                                                    {...field}
                                                    id="field-confirm-password"
                                                    autoComplete="new-password"
                                                    aria-invalid={fieldState.invalid || undefined}
                                                />
                                                {fieldState.invalid && (
                                                    <FieldError errors={[fieldState.error]} />
                                                )}
                                            </Field>
                                        )}
                                    />
                                    <Button type="submit" className="w-full" disabled={isPending}>
                                        {isPending ? (
                                            <>
                                                <Loader2 className="animate-spin" />
                                                <Trans>Please wait</Trans>
                                            </>
                                        ) : (
                                            <Trans>Set password and sign in</Trans>
                                        )}
                                    </Button>
                                </div>
                            </form>
                        </Form>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
