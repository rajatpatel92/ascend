/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { FaTimes } from 'react-icons/fa';
import { MdAddCircleOutline, MdEdit, MdExitToApp } from 'react-icons/md';
import { useModalBehavior } from '@/hooks/useModalBehavior';
import AddActivityForm, { type ActivityFormPreset } from './AddActivityForm';
import styles from './ActivitiesModal.module.css';

interface ActivityFormModalProps {
    isOpen: boolean;
    initialData?: any;
    preset?: ActivityFormPreset | null;
    accountsRefreshKey?: number;
    onClose: () => void;
    onSuccess: (isEdit: boolean) => void;
}

export default function ActivityFormModal({
    isOpen,
    initialData,
    preset,
    accountsRefreshKey,
    onClose,
    onSuccess
}: ActivityFormModalProps) {
    const { handleOverlayPointerDown, handleOverlayPointerUp } = useModalBehavior({
        isOpen,
        onClose
    });

    if (!isOpen) return null;

    const isEditing = Boolean(initialData);
    const isExitPosition = !isEditing && preset?.mode === 'exit-position';
    const symbolLabel = initialData?.investment?.symbol || preset?.symbol;

    const titleText = isEditing
        ? 'Edit Activity'
        : isExitPosition
            ? 'Exit Position'
            : 'Add Activity';

    const subtitleText = isEditing
        ? 'Update transaction date, quantity, price, fees, or account.'
        : isExitPosition
            ? 'Record a sell order to exit or trim your position. Select an account to populate held shares.'
            : symbolLabel
                ? `Record a buy, sell, dividend, DRIP, split, or transfer for ${symbolLabel}.`
                : 'Search a symbol and record a buy, sell, dividend, split, or transfer.';

    return (
        <div
            className={styles.overlay}
            onPointerDown={handleOverlayPointerDown}
            onPointerUp={handleOverlayPointerUp}
        >
            <div
                className={`${styles.modal} ${styles.modalWide}`}
                role="dialog"
                aria-modal="true"
                aria-labelledby="activity-modal-title"
            >
                <div className={styles.header}>
                    <div className={styles.headerTitleGroup}>
                        <span
                            className={`${styles.headerIcon} ${
                                isExitPosition ? styles.headerIconDanger : ''
                            }`}
                            aria-hidden="true"
                        >
                            {isEditing ? (
                                <MdEdit />
                            ) : isExitPosition ? (
                                <MdExitToApp />
                            ) : (
                                <MdAddCircleOutline />
                            )}
                        </span>
                        <div className={styles.headerText}>
                            <div className={styles.titleRow}>
                                <h2 id="activity-modal-title" className={styles.title}>
                                    {titleText}
                                </h2>
                                {symbolLabel && (
                                    <span className={`${styles.pill} ${styles.pillInfo}`}>
                                        {symbolLabel}
                                    </span>
                                )}
                            </div>
                            <p className={styles.subtitle}>{subtitleText}</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        className={styles.closeButton}
                        onClick={onClose}
                        aria-label="Close activity form"
                    >
                        <FaTimes aria-hidden="true" />
                    </button>
                </div>

                <AddActivityForm
                    inModal
                    initialData={initialData}
                    preset={preset}
                    accountsRefreshKey={accountsRefreshKey}
                    onCancel={onClose}
                    onSuccess={() => onSuccess(isEditing)}
                />
            </div>
        </div>
    );
}
