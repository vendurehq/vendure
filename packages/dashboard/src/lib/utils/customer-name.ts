/**
 * The text that names a customer: the first and last name, or the email address when the
 * customer has no name, as after a guest checkout or a registration without a name.
 */
export function getCustomerName(
    customer:
        | { firstName?: string | null; lastName?: string | null; emailAddress?: string | null }
        | null
        | undefined,
): string {
    const fullName = [customer?.firstName, customer?.lastName]
        .map(part => part?.trim())
        .filter(Boolean)
        .join(' ');
    return fullName || customer?.emailAddress?.trim() || '';
}
