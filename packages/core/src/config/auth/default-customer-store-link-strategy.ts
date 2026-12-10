import { CustomerStoreLinkStrategy } from './customer-store-link-strategy';

/**
 * @description
 * The default {@link CustomerStoreLinkStrategy}. Links a Customer to every Store in the Customer's
 * pool on sign-in.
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
