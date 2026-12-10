import { useScope } from '@/vdb/hooks/use-scope.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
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
    let spring = useSpring(value, animationConfig);
    let display = useTransform(spring, current => Math.round(current).toLocaleString());

    useEffect(() => {
        spring.set(value);
    }, [spring, value]);

    return <motion.span>{display}</motion.span>;
}

export function AnimatedCurrency({
    value,
    animationConfig = { mass: 0.8, stiffness: 75, damping: 15 },
}: {
    value: number;
    animationConfig?: AnimationConfig;
}) {
    const { market, store } = useScope();
    const { formatCurrency } = useLocalFormat();
    const currencyCode = market?.currencyCode ?? store?.defaultMarket?.currencyCode ?? 'USD';

    let spring = useSpring(value, animationConfig);
    let display = useTransform(spring, current => formatCurrency(current, currencyCode));

    useEffect(() => {
        spring.set(value);
    }, [spring, value]);

    return <motion.span>{display}</motion.span>;
}
