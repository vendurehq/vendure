import { Type } from '@vendure/common/lib/shared-types';

import { EmailEventHandler } from './handler/event-handler';
import { EventWithContext } from './types';

/**
 * @description
 * :::warning
 * `@vendure/email-plugin` is deprecated: it only receives security fixes, and will be removed in v5.
 * Define emails with `defineEmail()` of `@vendure/email` instead. See [Email
 * templates](/developer-guide/migrating-from-v3/email-templates) in the v4 migration guide.
 * :::
 *
 * An EmailEventListener is used to listen for events and set up a {@link EmailEventHandler} which
 * defines how an email will be generated from this event.
 *
 * @deprecated Use `defineEmail()` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 *
 * @docsCategory core plugins/EmailPlugin
 */
export class EmailEventListener<T extends string> {
    public type: T;
    constructor(type: T) {
        this.type = type;
    }

    /**
     * @description
     * Defines the event to listen for.
     */
    on<Event extends EventWithContext>(event: Type<Event>): EmailEventHandler<T, Event> {
        return new EmailEventHandler<T, Event>(this, event);
    }
}
