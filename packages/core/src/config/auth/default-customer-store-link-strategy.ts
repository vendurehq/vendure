import { CustomerStoreLinkStrategy } from './customer-store-link-strategy';

/**
 * @description
 * The default {@link CustomerStoreLinkStrategy}: a Customer is linked to every Store of its pool
 * which it signs in to.
 *
 * @docsCategory auth
 * @docsPage CustomerStoreLinkStrategy
 * @since 4.0.0
 */
export class DefaultCustomerStoreLinkStrategy implements CustomerStoreLinkStrategy {
    canLinkCustomerToStore(): boolean {
        return true;
    }
}
