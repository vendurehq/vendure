import { Injector, RequestContext } from '@vendure/core';

import { LoadTemplateInput, Partial } from '../types';

/**
 * @description
 * Loads email templates based on the given request context, type and template name
 * and return the template as a string.
 *
 * :::warning
 * `@vendure/email-plugin` is deprecated: it only receives security fixes, and will be removed in v5.
 * Templates of `@vendure/email` are part of the email definitions, and its `EmailTemplateLoader`
 * supplies overrides. See [Email templates](/developer-guide/migrating-from-v3/email-templates) in the
 * v4 migration guide.
 * :::
 *
 * @deprecated Use `EmailTemplateLoader` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 *
 * @example
 * ```ts
 * import { EmailPlugin, TemplateLoader } from '\@vendure/email-plugin';
 *
 * class MyTemplateLoader implements TemplateLoader {
 *      loadTemplate(injector, ctx, { type, templateName }){
 *          return myCustomTemplateFunction(ctx);
 *      }
 * }
 *
 * // In vendure-config.ts:
 * ...
 * EmailPlugin.init({
 *     templateLoader: new MyTemplateLoader()
 *     ...
 * })
 * ```
 *
 * @docsCategory core plugins/EmailPlugin
 * @docsPage TemplateLoader
 * @docsWeight 0
 */
export interface TemplateLoader {
    /**
     * @description
     * Load template and return it's content as a string
     */
    loadTemplate(injector: Injector, ctx: RequestContext, input: LoadTemplateInput): Promise<string>;

    /**
     * @description
     * Load partials and return their contents.
     * This method is only called during initialization, i.e. during server startup.
     */
    loadPartials?(): Promise<Partial[]>;
}
