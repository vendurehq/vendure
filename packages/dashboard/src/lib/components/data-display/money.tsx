import { Money as UiMoney } from '@vendure-io/ui/components/molecules/money';

/**
 * @description
 * Renders a monetary value (in integer minor units) using the shared
 * `@vendure-io/ui` `Money` molecule. Locale and minor-unit precision come from
 * the app-wide `FormatBridge` (mirroring `useLocalFormat`); the currency is
 * domain data supplied per call site. When `currency` is omitted the molecule
 * shows a plain number rather than mislabelling the amount as a default
 * currency. A `null` value, such as the price of a ProductVariant that has no
 * price, renders as a dash.
 */
export function Money(props: { value: any; currency?: string; [key: string]: any }) {
    const { value, currency } = props;
    // A ProductVariant with no price has a null price, which is not 0
    if (value === null) {
        return <span className="text-muted-foreground">—</span>;
    }
    return <UiMoney value={value} currency={currency} />;
}
