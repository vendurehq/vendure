import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { motion, useSpring, useTransform } from 'motion/react';
import { useEffect } from 'react';

type AnimationConfig = {
    mass?: number;
    stiffness?: number;
    damping?: number;
};

export function AnimatedNumber({
    value,
    animationConfig = { mass: 0.8, stiffness: 75, damping: 15 },
}: {
    value: number;
    animationConfig?: AnimationConfig;
}) {
    const { formatNumber } = useLocalFormat();
    let spring = useSpring(value, animationConfig);
    let display = useTransform(spring, current => formatNumber(Math.round(current)));

    useEffect(() => {
        spring.set(value);
    }, [spring, value]);

    return <motion.span>{display}</motion.span>;
}

export function AnimatedCurrency({
    value,
    currencyCode: givenCurrencyCode,
    animationConfig = { mass: 0.8, stiffness: 75, damping: 15 },
}: {
    value: number;
    /** Defaults to the currency of the Market of the scope. A Seller scope has no Market. */
    currencyCode?: string;
    animationConfig?: AnimationConfig;
}) {
    const { market, store } = useScope();
    const { formatCurrency } = useLocalFormat();
    const currencyCode =
        givenCurrencyCode ?? market?.currencyCode ?? store?.defaultMarket?.currencyCode ?? 'USD';

    let spring = useSpring(value, animationConfig);
    let display = useTransform(spring, current => formatCurrency(current, currencyCode));

    useEffect(() => {
        spring.set(value);
    }, [spring, value]);

    return <motion.span>{display}</motion.span>;
}
