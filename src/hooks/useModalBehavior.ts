'use client';

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

interface ModalBehaviorOptions {
    isOpen: boolean;
    onClose: () => void;
    disabled?: boolean;
}

let activeScrollLocks = 0;
let savedBodyOverflow = '';

/**
 * Shared accessibility and interaction behavior for custom dialog overlays:
 * - Escape key closes the modal (unless disabled)
 * - Body scroll is locked while open and restored cleanly when all modals close
 * - Backdrop click only closes if both pointerdown and pointerup occur on the overlay
 */
export function useModalBehavior({ isOpen, onClose, disabled = false }: ModalBehaviorOptions) {
    const pointerStartedOutsideRef = useRef(false);
    const onCloseRef = useRef(onClose);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        if (!isOpen) return;

        if (activeScrollLocks === 0) {
            savedBodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
        }
        activeScrollLocks += 1;

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !disabled) {
                event.preventDefault();
                onCloseRef.current();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            activeScrollLocks = Math.max(0, activeScrollLocks - 1);
            if (activeScrollLocks === 0) {
                document.body.style.overflow = savedBodyOverflow;
            }
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, disabled]);

    const handleOverlayPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        pointerStartedOutsideRef.current = event.target === event.currentTarget;
    };

    const handleOverlayPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!disabled && pointerStartedOutsideRef.current && event.target === event.currentTarget) {
            onCloseRef.current();
        }
        pointerStartedOutsideRef.current = false;
    };

    return {
        handleOverlayPointerDown,
        handleOverlayPointerUp
    };
}
