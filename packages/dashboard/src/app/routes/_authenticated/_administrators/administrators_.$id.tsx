import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Alert, AlertDescription } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { PasswordInput } from '@/vdb/components/ui/password-input.js';
import { RadioGroup, RadioGroupItem } from '@/vdb/components/ui/radio-group.js';
import { Separator } from '@/vdb/components/ui/separator.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ClockIcon, MailIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import {
    administratorDetailDocument,
    createAdministratorDocument,
    updateAdministratorDocument,
} from './administrators.graphql.js';
import { AdministratorInviteCard, useAdministratorSignInOptions } from './components/administrator-invite.js';
import { RolesPageBlock } from './components/roles-page-block.js';
import { RoleAssignmentValue, toRoleAssignmentInputs } from './utils/role-assignment-scopes.js';

type SignInMethod = 'invite' | 'password';

const DAY_MS = 24 * 60 * 60 * 1000;

const pageId = 'administrator-detail';

export const Route = createFileRoute('/_authenticated/_administrators/administrators_/$id')({
    component: AdministratorDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'enabled', content: 'list', rows: 2 },
                { column: 'main', blockId: 'main-form', rows: 2 },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'Administrator',
                },
                { column: 'main', blockId: 'roles', content: 'list', rows: 8, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: administratorDetailDocument,
        breadcrumb: (isNew, entity) => {
            const name = `${entity?.firstName} ${entity?.lastName}`;
            return [
                { path: '/administrators', label: <Trans>Administrators</Trans> },
                isNew ? <Trans>New administrator</Trans> : name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/**
 * The sign-in method in effect: only the options the configured strategies support can be.
 */
function getEffectiveSignInMethod(
    chosen: SignInMethod,
    canInvite: boolean,
    canSetPassword: boolean,
): SignInMethod {
    if (!canInvite) {
        return 'password';
    }
    if (!canSetPassword) {
        return 'invite';
    }
    return chosen;
}

function SubmitButtonLabel({
    inviting,
    creatingNewEntity,
}: Readonly<{ inviting: boolean; creatingNewEntity: boolean }>) {
    if (inviting) {
        return <Trans>Send invite</Trans>;
    }
    if (creatingNewEntity) {
        return <Trans>Create</Trans>;
    }
    return <Trans>Update</Trans>;
}

function AdministratorDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const { user } = useAuth();
    const { canInvite, canSetPassword } = useAdministratorSignInOptions();
    const [chosenSignInMethod, setChosenSignInMethod] = useState<SignInMethod>('password');
    const signInMethod = getEffectiveSignInMethod(chosenSignInMethod, canInvite, canSetPassword);
    const [confirmPassword, setConfirmPassword] = useState('');
    const inviting = creatingNewEntity && signInMethod === 'invite';
    // Read at submit time, so that the input reflects the option selected then.
    const invitingRef = useRef(inviting);
    invitingRef.current = inviting;

    const { form, submitHandler, entity, isPending, resetForm, refreshEntity } = useDetailPage({
        pageId,
        queryDocument: administratorDetailDocument,
        createDocument: createAdministratorDocument,
        updateDocument: updateAdministratorDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                firstName: entity.firstName,
                lastName: entity.lastName,
                emailAddress: entity.emailAddress,
                password: '',
                enabled: entity.user.enabled,
                customFields: entity.customFields,
            };
        },
        // The generated form seeds the deprecated roleIds list with []; sent as-is it would
        // strip the roles on the active channel. roleIds is also mutually exclusive with
        // roleAssignments on creation. Incomplete editor rows must not reach the input.
        transformCreateInput: input => {
            // With an invite, the server sends the link and the invitee chooses their own password.
            const transformed = {
                ...input,
                password: invitingRef.current ? undefined : input.password || undefined,
                roleAssignments: toRoleAssignmentInputs(
                    input.roleAssignments as unknown as RoleAssignmentValue[] | undefined,
                ),
            };
            delete transformed.roleIds;
            return transformed;
        },
        transformUpdateInput: input => {
            const transformed = {
                ...input,
                password: input.password || undefined,
            };
            delete transformed.roleIds;
            return transformed;
        },
        params: { id: params.id },
        onSuccess: async data => {
            if (creatingNewEntity && 'invite' in data && data.invite) {
                const emailAddress = data.emailAddress;
                const days = Math.round((new Date(data.invite.expiresAt).getTime() - Date.now()) / DAY_MS);
                const expiresIn =
                    days >= 1
                        ? plural(days, {
                              one: 'The link expires in # day.',
                              other: 'The link expires in # days.',
                          })
                        : undefined;
                toast.success(t`Invite sent to ${emailAddress}`, { description: expiresIn });
                resetForm();
                // The invite is saved, so there are no unsaved changes to warn about.
                await navigate({ to: '/administrators', ignoreBlocker: true });
                return;
            }
            toast(
                creatingNewEntity
                    ? t`Successfully created administrator`
                    : t`Successfully updated administrator`,
            );
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id } });
            }
        },
        onError: err => {
            toast(creatingNewEntity ? t`Failed to create administrator` : t`Failed to update administrator`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });
    // useDetailPage types the form on the update input, and roleAssignments is a creation
    // input only: once the administrator exists, assignments are edited through their own
    // mutations (RolesPageBlock), not through updateAdministrator.
    const createForm = form as unknown as UseFormReturn<{ roleAssignments: RoleAssignmentValue[] }>;

    const name = `${entity?.firstName} ${entity?.lastName}`;
    const password: string | undefined = form.watch('password');
    const choosingPassword = creatingNewEntity && signInMethod === 'password';
    const passwordsMismatch = choosingPassword && !!confirmPassword && password !== confirmPassword;
    const passwordIncomplete = choosingPassword && (!password || password !== confirmPassword);
    const invite = entity?.invite;
    const firstName = entity?.firstName;
    // The server refuses to let an Administrator disable themselves
    const isOwnAccount = !!entity && entity.id === user?.id;

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New administrator</Trans> : name}</PageTitle>

            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateAdministrator']}>
                    <Button
                        type="submit"
                        disabled={
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            passwordIncomplete ||
                            isPending
                        }
                    >
                        {inviting && <MailIcon />}
                        <SubmitButtonLabel inviting={inviting} creatingNewEntity={creatingNewEntity} />
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {!creatingNewEntity && (
                    <PageBlock column="side" blockId="enabled">
                        <FormFieldWrapper
                            control={form.control}
                            name="enabled"
                            label={<Trans>Enabled</Trans>}
                            description={
                                isOwnAccount ? (
                                    <Trans>You cannot disable your own account</Trans>
                                ) : (
                                    <Trans>
                                        A disabled administrator cannot log in. API keys they created keep
                                        working.
                                    </Trans>
                                )
                            }
                            render={({ field }) => (
                                <Switch
                                    checked={field.value}
                                    onCheckedChange={field.onChange}
                                    disabled={isOwnAccount}
                                />
                            )}
                        />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    <div className="md:grid md:grid-cols-2 gap-4">
                        <FormFieldWrapper
                            control={form.control}
                            name="firstName"
                            label={<Trans>First name</Trans>}
                            render={({ field }) => <Input placeholder="" {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="lastName"
                            label={<Trans>Last name</Trans>}
                            render={({ field }) => <Input placeholder="" {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="emailAddress"
                            label={<Trans>Email Address or identifier</Trans>}
                            render={({ field }) => <Input placeholder="" {...field} />}
                        />
                        {!creatingNewEntity && !invite && (
                            <FormFieldWrapper
                                control={form.control}
                                name="password"
                                label={<Trans>Password</Trans>}
                                render={({ field }) => <PasswordInput {...field} />}
                            />
                        )}
                    </div>
                    {creatingNewEntity && (canInvite || canSetPassword) && (
                        <>
                            <Separator className="my-6" />
                            <SignInMethodChoice
                                value={signInMethod}
                                onChange={setChosenSignInMethod}
                                canInvite={canInvite}
                                canSetPassword={canSetPassword}
                            />
                            {choosingPassword && (
                                <div className="md:grid md:grid-cols-2 gap-4 mt-4">
                                    <FormFieldWrapper
                                        control={form.control}
                                        name="password"
                                        label={<Trans>Password</Trans>}
                                        render={({ field }) => <PasswordInput {...field} />}
                                    />
                                    <Field data-invalid={passwordsMismatch || undefined}>
                                        <FieldLabel htmlFor="confirm-password">
                                            <Trans>Confirm password</Trans>
                                        </FieldLabel>
                                        <PasswordInput
                                            id="confirm-password"
                                            value={confirmPassword}
                                            onChange={event => setConfirmPassword(event.target.value)}
                                            aria-invalid={passwordsMismatch || undefined}
                                        />
                                        {passwordsMismatch && (
                                            <FieldError>
                                                <Trans>Passwords do not match</Trans>
                                            </FieldError>
                                        )}
                                    </Field>
                                </div>
                            )}
                        </>
                    )}
                    {!creatingNewEntity && invite && (
                        <>
                            <Separator className="my-6" />
                            <div className="flex flex-col gap-2">
                                <Label>
                                    <Trans>Password</Trans>
                                </Label>
                                <Alert>
                                    <ClockIcon />
                                    <AlertDescription>
                                        <Trans>
                                            {firstName} hasn't accepted the invite yet, so no password is set.{' '}
                                            {firstName} picks one when opening the invite link.
                                        </Trans>
                                    </AlertDescription>
                                </Alert>
                            </div>
                        </>
                    )}
                </PageBlock>
                {!creatingNewEntity && entity && invite && (
                    <PageBlock column="side" blockId="invite" title={<Trans>Invite</Trans>}>
                        <AdministratorInviteCard
                            administratorId={entity.id}
                            invite={invite}
                            enabled={entity.user.enabled}
                            onResent={() => refreshEntity()}
                            onRevoked={() => navigate({ to: '/administrators', ignoreBlocker: true })}
                        />
                    </PageBlock>
                )}
                <CustomFieldsPageBlock column="main" entityType="Administrator" control={form.control} />
                <RolesPageBlock
                    column="main"
                    createForm={creatingNewEntity ? createForm : undefined}
                    user={entity?.user}
                    onChange={refreshEntity}
                />
            </PageLayout>
        </Page>
    );
}

function SignInMethodChoice({
    value,
    onChange,
    canInvite,
    canSetPassword,
}: Readonly<{
    value: SignInMethod;
    onChange: (value: SignInMethod) => void;
    canInvite: boolean;
    canSetPassword: boolean;
}>) {
    const optionClassName =
        'flex items-start gap-3 rounded-md border p-4 cursor-pointer has-[[data-checked]]:border-primary has-[[data-checked]]:bg-primary/5';
    return (
        <div className="flex flex-col gap-3">
            <Label>
                <Trans>How will they sign in?</Trans>
            </Label>
            <RadioGroup
                value={value}
                onValueChange={(next: unknown) => onChange(next as SignInMethod)}
                className="md:grid md:grid-cols-2 gap-4"
            >
                {canInvite && (
                    <label htmlFor="sign-in-invite" className={optionClassName}>
                        <RadioGroupItem value="invite" id="sign-in-invite" className="mt-0.5" />
                        <span className="flex flex-col gap-1">
                            <span className="font-medium">
                                <Trans>Email them an invite link</Trans>
                            </span>
                            <span className="text-sm text-muted-foreground">
                                <Trans>They choose their own password. The link works once.</Trans>
                            </span>
                        </span>
                    </label>
                )}
                {canSetPassword && (
                    <label htmlFor="sign-in-password" className={optionClassName}>
                        <RadioGroupItem value="password" id="sign-in-password" className="mt-0.5" />
                        <span className="flex flex-col gap-1">
                            <span className="font-medium">
                                <Trans>Set a password now</Trans>
                            </span>
                            <span className="text-sm text-muted-foreground">
                                <Trans>For scripts, seeding, or shops without email set up.</Trans>
                            </span>
                        </span>
                    </label>
                )}
            </RadioGroup>
        </div>
    );
}
