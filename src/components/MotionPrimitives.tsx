'use client';

import React, { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { AnimatePresence, animate, m } from 'framer-motion';
import { useTheme } from '@/context/ThemeContext';
import { useModalBehavior } from '@/hooks/useModalBehavior';
import {
    BACKDROP_VARIANTS,
    MOTION_EASE_STANDARD,
    createBottomSheetVariants,
    createFadeVariants,
    createIndicatorTransition,
    createModalPanelVariants,
    createPageVariants,
    createPopoverVariants,
    createStaggerContainerVariants,
    createStaggerItemVariants,
    createTabPanelVariants,
} from '@/lib/motion';

interface PageTransitionProps {
    children: React.ReactNode;
    subtle?: boolean;
    className?: string;
}

export function PageTransition({ children, subtle = false, className }: PageTransitionProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const variants = useMemo(() => createPageVariants(reduced, subtle), [reduced, subtle]);

    return (
        <m.div
            className={className}
            variants={variants}
            initial="initial"
            animate="animate"
        >
            {children}
        </m.div>
    );
}

interface FadeInContentProps {
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
}

export function FadeInContent({ children, className, style }: FadeInContentProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const variants = useMemo(() => createFadeVariants(reduced), [reduced]);

    return (
        <m.div
            className={className}
            style={style}
            variants={variants}
            initial="initial"
            animate="animate"
        >
            {children}
        </m.div>
    );
}

interface StaggerGroupProps {
    children: React.ReactNode;
    className?: string;
}

export function StaggerGroup({ children, className }: StaggerGroupProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const variants = useMemo(() => createStaggerContainerVariants(reduced), [reduced]);

    return (
        <m.div
            className={className}
            variants={variants}
            initial="initial"
            animate="animate"
        >
            {children}
        </m.div>
    );
}

interface StaggerItemProps {
    children: React.ReactNode;
    className?: string;
}

export function StaggerItem({ children, className }: StaggerItemProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const variants = useMemo(() => createStaggerItemVariants(reduced), [reduced]);

    return (
        <m.div className={className} variants={variants}>
            {children}
        </m.div>
    );
}

export interface ModalOverlayProps {
    children: React.ReactNode;
    overlayClassName?: string;
    panelClassName?: string;
    onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void;
    role?: string;
    ariaModal?: boolean;
    ariaLabelledBy?: string;
    ariaDescribedBy?: string;
    ariaLabel?: string;
}

export function ModalOverlay({
    children,
    overlayClassName,
    panelClassName,
    onPointerDown,
    onPointerUp,
    role = 'dialog',
    ariaModal = true,
    ariaLabelledBy,
    ariaDescribedBy,
    ariaLabel,
}: ModalOverlayProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const panelVariants = useMemo(() => createModalPanelVariants(reduced), [reduced]);

    return (
        <m.div
            className={overlayClassName}
            variants={BACKDROP_VARIANTS}
            initial="initial"
            animate="animate"
            exit="exit"
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
        >
            <m.div
                className={panelClassName}
                variants={panelVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                role={role}
                aria-modal={ariaModal}
                aria-labelledby={ariaLabelledBy}
                aria-describedby={ariaDescribedBy}
                aria-label={ariaLabel}
            >
                {children}
            </m.div>
        </m.div>
    );
}

interface ModalShellProps extends ModalOverlayProps {
    isOpen: boolean;
}

export function ModalShell({ isOpen, children, ...rest }: ModalShellProps) {
    return (
        <AnimatePresence>
            {isOpen && (
                <ModalOverlay key="modal-overlay" {...rest}>
                    {children}
                </ModalOverlay>
            )}
        </AnimatePresence>
    );
}

interface BottomSheetShellProps {
    isOpen: boolean;
    onClose: () => void;
    children: React.ReactNode;
    backdropClassName?: string;
    panelClassName?: string;
    ariaLabel?: string;
}

export function BottomSheetShell({
    isOpen,
    onClose,
    children,
    backdropClassName,
    panelClassName,
    ariaLabel,
}: BottomSheetShellProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const sheetVariants = useMemo(() => createBottomSheetVariants(reduced), [reduced]);
    const { handleOverlayPointerDown, handleOverlayPointerUp } = useModalBehavior({
        isOpen,
        onClose,
    });

    return (
        <AnimatePresence>
            {isOpen && (
                <m.div
                    key="bottom-sheet"
                    className={backdropClassName}
                    variants={BACKDROP_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    onPointerDown={handleOverlayPointerDown}
                    onPointerUp={handleOverlayPointerUp}
                >
                    <m.div
                        className={panelClassName}
                        variants={sheetVariants}
                        initial="initial"
                        animate="animate"
                        exit="exit"
                        role="dialog"
                        aria-modal="true"
                        aria-label={ariaLabel}
                    >
                        {children}
                    </m.div>
                </m.div>
            )}
        </AnimatePresence>
    );
}

interface PopoverShellProps {
    isOpen: boolean;
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    role?: string;
    ariaLabel?: string;
}

export function PopoverShell({
    isOpen,
    children,
    className,
    style,
    role = 'dialog',
    ariaLabel,
}: PopoverShellProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const popoverVariants = useMemo(() => createPopoverVariants(reduced), [reduced]);

    return (
        <AnimatePresence>
            {isOpen && (
                <m.div
                    key="popover"
                    className={className}
                    style={style}
                    role={role}
                    aria-label={ariaLabel}
                    variants={popoverVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                >
                    {children}
                </m.div>
            )}
        </AnimatePresence>
    );
}

interface SlidingIndicatorProps {
    layoutId: string;
    className?: string;
    style?: React.CSSProperties;
}

export function SlidingIndicator({ layoutId, className, style }: SlidingIndicatorProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const transition = useMemo(() => createIndicatorTransition(reduced), [reduced]);

    return (
        <m.span
            layoutId={reduced ? undefined : layoutId}
            transition={transition}
            className={className}
            style={style}
            aria-hidden="true"
        />
    );
}

interface TabPanelTransitionProps {
    panelKey: string;
    children: React.ReactNode;
    className?: string;
    role?: string;
    id?: string;
    ariaLabelledBy?: string;
    tabIndex?: number;
}

export function TabPanelTransition({
    panelKey,
    children,
    className,
    role,
    id,
    ariaLabelledBy,
    tabIndex,
}: TabPanelTransitionProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const variants = useMemo(() => createTabPanelVariants(reduced), [reduced]);

    return (
        <m.div
            key={panelKey}
            variants={variants}
            initial="initial"
            animate="animate"
            className={className}
            role={role}
            id={id}
            aria-labelledby={ariaLabelledBy}
            tabIndex={tabIndex}
        >
            {children}
        </m.div>
    );
}

interface AnimatedNumberProps {
    value: number;
    format: (n: number) => string;
    className?: string;
}

export function AnimatedNumber({ value, format, className }: AnimatedNumberProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';
    const [displayValue, setDisplayValue] = useState(value);
    const prevValueRef = useRef(value);
    const currentValueRef = useRef(value);

    useEffect(() => {
        if (reduced || !Number.isFinite(value) || !Number.isFinite(prevValueRef.current)) {
            prevValueRef.current = value;
            currentValueRef.current = value;
            const raf = requestAnimationFrame(() => setDisplayValue(value));
            return () => cancelAnimationFrame(raf);
        }

        const from = prevValueRef.current;
        if (Math.abs(value - from) < 1e-9) {
            prevValueRef.current = value;
            currentValueRef.current = value;
            const raf = requestAnimationFrame(() => setDisplayValue(value));
            return () => cancelAnimationFrame(raf);
        }

        const controls = animate(from, value, {
            duration: 0.35,
            ease: MOTION_EASE_STANDARD,
            onUpdate: (latest) => {
                currentValueRef.current = latest;
                setDisplayValue(latest);
            },
            onComplete: () => {
                prevValueRef.current = value;
                currentValueRef.current = value;
                setDisplayValue(value);
            },
        });

        return () => {
            controls.stop();
            prevValueRef.current = currentValueRef.current;
        };
    }, [value, reduced]);

    const rendered = reduced || !Number.isFinite(value) ? value : displayValue;

    return (
        <span className={className} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {format(rendered)}
        </span>
    );
}

interface CollapsibleBannerProps {
    isVisible: boolean;
    children: React.ReactNode;
    className?: string;
}

export function CollapsibleBanner({ isVisible, children, className }: CollapsibleBannerProps) {
    const { resolvedMotion } = useTheme();
    const reduced = resolvedMotion === 'reduced';

    return (
        <AnimatePresence initial={false}>
            {isVisible && (
                <m.div
                    key="collapsible-banner"
                    className={className}
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{
                        duration: reduced ? 0.08 : 0.18,
                        ease: MOTION_EASE_STANDARD,
                    }}
                    style={{ overflow: 'hidden' }}
                >
                    {children}
                </m.div>
            )}
        </AnimatePresence>
    );
}
