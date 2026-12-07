import { ScopeSwitcher } from './scope-switcher.js';

/**
 * @description
 * The Channel switcher of Dashboards before 4.0.0. It renders the {@link ScopeSwitcher}.
 *
 * @deprecated Use {@link ScopeSwitcher}, with {@link MarketPicker} and
 * {@link ContentLanguageMenu}. Removed with Channel.
 */
export function ChannelSwitcher() {
    return <ScopeSwitcher />;
}
