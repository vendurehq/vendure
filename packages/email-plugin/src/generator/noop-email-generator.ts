import { EmailGenerator } from './email-generator';

/**
 * Simply passes through the subject and template content without modification.
 *
 * @deprecated `@vendure/email` has no email generators. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export class NoopEmailGenerator implements EmailGenerator {
    generate(from: string, subject: string, body: string, templateVars: any) {
        return { from, subject, body };
    }
}
