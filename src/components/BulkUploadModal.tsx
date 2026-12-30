/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { useEffect, useState, useRef } from 'react';
import { useIsPresent } from 'framer-motion';
import { FaCloudUploadAlt, FaCheckCircle, FaSpinner, FaTimes } from 'react-icons/fa';
import { useModalBehavior } from '@/hooks/useModalBehavior';
import { ModalOverlay } from './MotionPrimitives';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import type { CustomColumnMapping } from '@/lib/importers/types';
import modalStyles from './ActivitiesModal.module.css';
import styles from './BulkUploadModal.module.css';

interface BulkUploadModalProps {
    onClose: () => void;
    onSuccess: (importedCount?: number) => void;
}

interface AccountOption {
    id: string;
    name: string;
    displayName?: string | null;
    type: string;
    currency: string;
    platform?: { name?: string } | null;
}

interface ImportTemplateRecord {
    id: string;
    name: string;
    brokerSlug?: string | null;
    mappingConfig: CustomColumnMapping;
}

type Step = 'UPLOAD' | 'VALIDATING' | 'MAP_COLUMNS' | 'REVIEW' | 'IMPORTING' | 'SUCCESS';

const SUPPORTED_BROKERS = [
    'Wealthsimple CSV',
    'Questrade CSV / XLSX',
    'TD / RBC / BMO / CIBC CSV',
    'IBKR CSV & Flex XML',
    'Schwab / Fidelity / Vanguard',
    'Zerodha CSV / XLSX',
    'CAMS / KFintech CAS',
    'Ghostfolio JSON / CSV',
    'Portfolio Performance CSV',
    'Ascend Standard CSV',
    'Custom CSV / TSV',
];

const ACCEPTED_EXTS = ['.csv', '.tsv', '.xlsx', '.xml', '.json'];

function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

export default function BulkUploadModal({ onClose, onSuccess }: BulkUploadModalProps) {
    const [step, setStep] = useState<Step>('UPLOAD');
    const [file, setFile] = useState<File | null>(null);
    const [rawPayload, setRawPayload] = useState<{ content?: string; base64Xlsx?: string; fileName: string } | null>(null);
    const [isDragOver, setIsDragOver] = useState(false);
    const [validationResult, setValidationResult] = useState<any>(null);
    const [importStats, setImportStats] = useState<{ count: number; skippedDuplicates: number }>({ count: 0, skippedDuplicates: 0 });
    const [error, setError] = useState<string | null>(null);

    const [accounts, setAccounts] = useState<AccountOption[]>([]);
    const [targetAccountId, setTargetAccountId] = useState('');
    const [templates, setTemplates] = useState<ImportTemplateRecord[]>([]);
    const [selectedTemplateId, setSelectedTemplateId] = useState('');

    // Visual Column Mapper state
    const [mapperHeaders, setMapperHeaders] = useState<string[]>([]);
    const [mapperSamples, setMapperSamples] = useState<Record<string, string>[]>([]);
    const [mapping, setMapping] = useState<CustomColumnMapping>({
        dateCol: '',
        typeCol: '',
        symbolCol: '',
        qtyCol: '',
        priceCol: '',
        totalAmountCol: '',
        feeCol: '',
        currencyCol: '',
        fxRateCol: '',
        externalRefCol: '',
        dateFormat: 'AUTO',
        numberLocale: 'AUTO',
        defaultCurrency: 'CAD',
    });
    const [newTemplateName, setNewTemplateName] = useState('');
    const [savingTemplate, setSavingTemplate] = useState(false);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const isPresent = useIsPresent();
    const isBusy = step === 'VALIDATING' || step === 'IMPORTING';

    const { handleOverlayPointerDown, handleOverlayPointerUp } = useModalBehavior({
        isOpen: isPresent,
        onClose,
        disabled: isBusy,
    });

    useEffect(() => {
        const controller = new AbortController();
        Promise.all([
            fetch('/api/accounts', { signal: controller.signal, cache: 'no-store' }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
            fetch('/api/import-templates', { signal: controller.signal, cache: 'no-store' }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
        ]).then(([accs, tpls]) => {
            if (Array.isArray(accs)) setAccounts(accs);
            if (Array.isArray(tpls)) setTemplates(tpls);
        });
        return () => controller.abort();
    }, []);

    const isSupportedFile = (candidate: File): boolean => {
        const lower = candidate.name.toLowerCase();
        return ACCEPTED_EXTS.some((ext) => lower.endsWith(ext));
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selected = e.target.files?.[0];
        if (!selected) return;
        if (!isSupportedFile(selected)) {
            setError('Supported formats: .csv, .tsv, .xlsx, .xml (IBKR Flex), and .json (Ghostfolio).');
            return;
        }
        setFile(selected);
        setRawPayload(null);
        setError(null);
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDragOver(false);
        const dropped = e.dataTransfer.files?.[0];
        if (!dropped) return;
        if (!isSupportedFile(dropped)) {
            setError('Supported formats: .csv, .tsv, .xlsx, .xml (IBKR Flex), and .json (Ghostfolio).');
            return;
        }
        setFile(dropped);
        setRawPayload(null);
        setError(null);
    };

    const submitValidation = async (
        payload: { content?: string; base64Xlsx?: string; fileName: string },
        customMapping?: CustomColumnMapping
    ) => {
        setStep('VALIDATING');
        setError(null);
        try {
            const res = await fetch('/api/activities/import/validate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...payload,
                    ...(targetAccountId ? { targetAccountId } : {}),
                    ...(customMapping ? { templateMapping: customMapping } : {}),
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Validation failed');
            }

            if (data.detectedFormat === 'UNKNOWN_CSV' && Array.isArray(data.headers)) {
                setMapperHeaders(data.headers);
                setMapperSamples(Array.isArray(data.sampleRows) ? data.sampleRows : []);
                setMapping((prev) => ({
                    ...prev,
                    dateCol: prev.dateCol || data.headers.find((h: string) => /date/i.test(h)) || data.headers[0] || '',
                    typeCol: prev.typeCol || data.headers.find((h: string) => /type|action|tx/i.test(h)) || '',
                    symbolCol: prev.symbolCol || data.headers.find((h: string) => /sym|tick|isin/i.test(h)) || '',
                    qtyCol: prev.qtyCol || data.headers.find((h: string) => /qty|quant|share|unit/i.test(h)) || '',
                    priceCol: prev.priceCol || data.headers.find((h: string) => /price|nav|rate/i.test(h)) || '',
                    totalAmountCol: prev.totalAmountCol || data.headers.find((h: string) => /amount|total|value/i.test(h)) || '',
                    feeCol: prev.feeCol || data.headers.find((h: string) => /fee|comm/i.test(h)) || '',
                    currencyCol: prev.currencyCol || data.headers.find((h: string) => /curr|ccy/i.test(h)) || '',
                }));
                setStep('MAP_COLUMNS');
                return;
            }

            setValidationResult(data);
            setStep('REVIEW');
        } catch (err: any) {
            setError(err.message || 'Validation failed.');
            setStep('UPLOAD');
        }
    };

    const handleUpload = async () => {
        if (!file) return;
        const lower = file.name.toLowerCase();
        let payload: { content?: string; base64Xlsx?: string; fileName: string };
        if (lower.endsWith('.xlsx')) {
            const buf = await file.arrayBuffer();
            payload = { base64Xlsx: arrayBufferToBase64(buf), fileName: file.name };
        } else {
            const text = await file.text();
            payload = { content: text, fileName: file.name };
        }
        setRawPayload(payload);

        const chosenTpl = templates.find((t) => t.id === selectedTemplateId);
        await submitValidation(payload, chosenTpl?.mappingConfig);
    };

    const handleApplyMapping = async () => {
        if (!rawPayload || !mapping.dateCol) {
            setError('Please choose at least the Date column.');
            return;
        }
        await submitValidation(rawPayload, mapping);
    };

    const handleSaveTemplate = async () => {
        if (!newTemplateName.trim() || !mapping.dateCol) {
            setError('Provide a template name and select a Date column before saving.');
            return;
        }
        setSavingTemplate(true);
        setError(null);
        try {
            const res = await fetch('/api/import-templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: newTemplateName.trim(),
                    mappingConfig: mapping,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to save template');
            setTemplates((prev) => [...prev.filter((t) => t.id !== data.id), data].sort((a, b) => a.name.localeCompare(b.name)));
            setSelectedTemplateId(data.id);
            setNewTemplateName('');
        } catch (err: any) {
            setError(err.message || 'Failed to save mapping template.');
        } finally {
            setSavingTemplate(false);
        }
    };

    const handleImport = async () => {
        if (!validationResult || !validationResult.valid) return;
        const rows = Array.isArray(validationResult.data) ? validationResult.data : [];
        const actionable = rows.filter((r: any) => !r.isDuplicate);
        if (actionable.length === 0) {
            setImportStats({ count: 0, skippedDuplicates: rows.length });
            setStep('SUCCESS');
            return;
        }

        setStep('IMPORTING');
        setError(null);
        try {
            const res = await fetch('/api/activities/import/execute', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activities: rows }),
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Import failed');
            }
            setImportStats({
                count: Number(data.count) || 0,
                skippedDuplicates: Number(data.skippedDuplicates) || 0,
            });
            emitLiveSyncEvent('ACTIVITIES_CHANGED', { reason: 'universal-import' });
            setStep('SUCCESS');
        } catch (err: any) {
            setError(err.message || 'Import failed');
            setStep('REVIEW');
        }
    };

    const validRows = Array.isArray(validationResult?.data) ? validationResult.data : [];
    const errorRows = Array.isArray(validationResult?.errors) ? validationResult.errors : [];
    const duplicateCount = validationResult?.duplicateCount ?? validRows.filter((r: any) => r.isDuplicate).length;
    const newCount = Math.max(0, validRows.length - duplicateCount);

    const renderColSelect = (label: string, key: keyof CustomColumnMapping, required = false) => (
        <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel}>
                {label}
                {required ? ' *' : ''}
            </label>
            <select
                className={styles.fieldSelect}
                value={String(mapping[key] || '')}
                onChange={(e) => setMapping((prev) => ({ ...prev, [key]: e.target.value }))}
            >
                <option value="">{required ? 'Select column...' : '— Skip —'}</option>
                {mapperHeaders.map((h) => (
                    <option key={h} value={h}>{h}</option>
                ))}
            </select>
        </div>
    );

    return (
        <ModalOverlay
            overlayClassName={modalStyles.overlay}
            panelClassName={`${modalStyles.modal} ${modalStyles.modalMd}`}
            onPointerDown={handleOverlayPointerDown}
            onPointerUp={handleOverlayPointerUp}
            ariaLabelledBy="bulk-upload-title"
        >
            <div className={modalStyles.header}>
                <div className={modalStyles.headerTitleGroup}>
                    <span className={modalStyles.headerIcon} aria-hidden="true">
                        <FaCloudUploadAlt />
                    </span>
                    <div className={modalStyles.headerText}>
                        <h2 id="bulk-upload-title" className={modalStyles.title}>
                            Universal Brokerage Importer
                        </h2>
                        <p className={modalStyles.subtitle}>
                            100% local statement parser with SHA-256 duplicate protection — no third-party aggregators.
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    className={modalStyles.closeButton}
                    onClick={onClose}
                    disabled={isBusy}
                    aria-label="Close import modal"
                >
                    <FaTimes aria-hidden="true" />
                </button>
            </div>

            <div className={modalStyles.body}>
                <div className={modalStyles.stepper} aria-label="Import progress">
                    <span className={`${modalStyles.stepBadge} ${step === 'UPLOAD' || step === 'VALIDATING' ? modalStyles.stepActive : modalStyles.stepDone}`}>
                        1. Upload
                    </span>
                    {step === 'MAP_COLUMNS' && (
                        <span className={`${modalStyles.stepBadge} ${modalStyles.stepActive}`}>
                            1b. Map Columns
                        </span>
                    )}
                    <span className={`${modalStyles.stepBadge} ${step === 'REVIEW' || step === 'IMPORTING' ? modalStyles.stepActive : step === 'SUCCESS' ? modalStyles.stepDone : ''}`}>
                        2. Review
                    </span>
                    <span className={`${modalStyles.stepBadge} ${step === 'SUCCESS' ? modalStyles.stepDone : ''}`}>
                        3. Complete
                    </span>
                </div>

                {error && (
                    <div className={modalStyles.errorBanner} role="alert">
                        {error}
                    </div>
                )}

                {step === 'UPLOAD' && (
                    <>
                        <div className={styles.controlRow}>
                            <div className={styles.fieldGroup}>
                                <label htmlFor="import-target-account" className={styles.fieldLabel}>
                                    Target Account (for single-account broker exports)
                                </label>
                                <select
                                    id="import-target-account"
                                    className={styles.fieldSelect}
                                    value={targetAccountId}
                                    onChange={(e) => setTargetAccountId(e.target.value)}
                                >
                                    <option value="">Auto-detect from file</option>
                                    {accounts.map((acc) => (
                                        <option key={acc.id} value={acc.id}>
                                            {(acc.displayName || acc.name)} — {acc.type} ({acc.currency}{acc.platform?.name ? ` · ${acc.platform.name}` : ''})
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className={styles.fieldGroup}>
                                <label htmlFor="import-saved-template" className={styles.fieldLabel}>
                                    Saved Mapping Template (Optional)
                                </label>
                                <select
                                    id="import-saved-template"
                                    className={styles.fieldSelect}
                                    value={selectedTemplateId}
                                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                                >
                                    <option value="">Auto-detect format</option>
                                    {templates.map((tpl) => (
                                        <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div
                            role="button"
                            tabIndex={0}
                            className={`${styles.dropZone} ${isDragOver ? styles.dropZoneActive : ''}`}
                            onClick={() => fileInputRef.current?.click()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    fileInputRef.current?.click();
                                }
                            }}
                            onDragOver={(e) => {
                                e.preventDefault();
                                setIsDragOver(true);
                            }}
                            onDragLeave={() => setIsDragOver(false)}
                            onDrop={handleDrop}
                        >
                            <FaCloudUploadAlt className={styles.uploadIcon} aria-hidden="true" />
                            <p className={styles.dropTitle}>Click or drag &amp; drop a brokerage export</p>
                            <p className={styles.dropSubtitle}>Supports .csv, .tsv, .xlsx, .xml (IBKR Flex), and .json (Ghostfolio)</p>
                            <input
                                type="file"
                                ref={fileInputRef}
                                onChange={handleFileChange}
                                accept=".csv,.tsv,.xlsx,.xml,.json"
                                style={{ display: 'none' }}
                            />
                        </div>

                        {file && (
                            <div className={styles.selectedFileCard}>
                                <div className={styles.selectedFileMeta}>
                                    <span className={styles.fileName}>{file.name}</span>
                                    <span className={styles.fileSize}>{(file.size / 1024).toFixed(1)} KB</span>
                                </div>
                                <button
                                    type="button"
                                    className={modalStyles.ghostBtn}
                                    onClick={() => {
                                        setFile(null);
                                        setRawPayload(null);
                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                    }}
                                >
                                    Remove
                                </button>
                            </div>
                        )}

                        <div className={styles.schemaBox}>
                            <span className={styles.schemaLabel}>Supported Zero-Aggregator Formats</span>
                            <div className={styles.columnPills}>
                                {SUPPORTED_BROKERS.map((label) => (
                                    <span key={label} className={styles.columnPill}>{label}</span>
                                ))}
                            </div>
                        </div>
                    </>
                )}

                {step === 'VALIDATING' && (
                    <div className={modalStyles.loadingState}>
                        <FaSpinner className={modalStyles.spinner} aria-hidden="true" />
                        <p style={{ margin: 0 }}>Detecting format, resolving symbols, and checking SHA-256 duplicates...</p>
                    </div>
                )}

                {step === 'MAP_COLUMNS' && (
                    <>
                        <span className={styles.formatPill}>Detected: Unrecognized CSV — Map Columns</span>
                        <div className={styles.mapperGrid}>
                            {renderColSelect('Date', 'dateCol', true)}
                            {renderColSelect('Action / Type', 'typeCol')}
                            {renderColSelect('Symbol / Ticker', 'symbolCol')}
                            {renderColSelect('Quantity / Shares', 'qtyCol')}
                            {renderColSelect('Unit Price', 'priceCol')}
                            {renderColSelect('Total Amount', 'totalAmountCol')}
                            {renderColSelect('Fee / Commission', 'feeCol')}
                            {renderColSelect('Currency', 'currencyCol')}
                            {renderColSelect('Trade FX Rate', 'fxRateCol')}
                            {renderColSelect('External Ref / Trade ID', 'externalRefCol')}
                            <div className={styles.fieldGroup}>
                                <label className={styles.fieldLabel}>Date Format</label>
                                <select
                                    className={styles.fieldSelect}
                                    value={mapping.dateFormat || 'AUTO'}
                                    onChange={(e) => setMapping((prev) => ({ ...prev, dateFormat: e.target.value as CustomColumnMapping['dateFormat'] }))}
                                >
                                    <option value="AUTO">Auto-detect</option>
                                    <option value="ISO">YYYY-MM-DD</option>
                                    <option value="MDY">MM/DD/YYYY</option>
                                    <option value="DMY">DD/MM/YYYY</option>
                                </select>
                            </div>
                            <div className={styles.fieldGroup}>
                                <label className={styles.fieldLabel}>Number Locale</label>
                                <select
                                    className={styles.fieldSelect}
                                    value={mapping.numberLocale || 'AUTO'}
                                    onChange={(e) => setMapping((prev) => ({ ...prev, numberLocale: e.target.value as CustomColumnMapping['numberLocale'] }))}
                                >
                                    <option value="AUTO">Auto-detect</option>
                                    <option value="US">1,234.56 (US/CA/IN)</option>
                                    <option value="EU">1.234,56 (EU)</option>
                                </select>
                            </div>
                        </div>

                        <div className={styles.templateSaveRow}>
                            <div className={styles.fieldGroup} style={{ flex: 1 }}>
                                <label htmlFor="save-tpl-name" className={styles.fieldLabel}>Save as reusable template (optional)</label>
                                <input
                                    id="save-tpl-name"
                                    type="text"
                                    className={styles.fieldInput}
                                    placeholder="e.g. My Credit Union CSV"
                                    value={newTemplateName}
                                    onChange={(e) => setNewTemplateName(e.target.value)}
                                />
                            </div>
                            <button
                                type="button"
                                className={modalStyles.secondaryBtn}
                                disabled={savingTemplate}
                                onClick={handleSaveTemplate}
                            >
                                {savingTemplate ? 'Saving...' : 'Save Template'}
                            </button>
                        </div>

                        {mapperSamples.length > 0 && (
                            <div className={modalStyles.tableWrap}>
                                <table className={modalStyles.modalTable}>
                                    <thead>
                                        <tr>
                                            {mapperHeaders.slice(0, 6).map((h) => (
                                                <th key={h}>{h}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {mapperSamples.slice(0, 3).map((row, idx) => (
                                            <tr key={idx}>
                                                {mapperHeaders.slice(0, 6).map((h) => (
                                                    <td key={h}>{row[h]}</td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                )}

                {step === 'REVIEW' && validationResult && (
                    <>
                        {validationResult.detectedFormatLabel && (
                            <span className={styles.formatPill}>
                                Detected: {validationResult.detectedFormatLabel}
                            </span>
                        )}

                        <div className={styles.summaryGrid}>
                            <div className={styles.statCard}>
                                <span className={styles.statLabel}>New Activities</span>
                                <span className={`${styles.statValue} ${styles.statPositive}`}>{newCount}</span>
                            </div>
                            <div className={styles.statCard}>
                                <span className={styles.statLabel}>Duplicates Skipped</span>
                                <span className={`${styles.statValue} ${styles.statMuted}`}>{duplicateCount}</span>
                            </div>
                            <div className={styles.statCard}>
                                <span className={styles.statLabel}>DRIP / Cash</span>
                                <span className={styles.statValue}>
                                    {(validationResult.mappedDripCount ?? 0)}/{(validationResult.cashEntryCount ?? 0)}
                                </span>
                            </div>
                            <div className={styles.statCard}>
                                <span className={styles.statLabel}>Errors</span>
                                <span className={`${styles.statValue} ${errorRows.length > 0 ? styles.statDanger : ''}`}>
                                    {errorRows.length}
                                </span>
                            </div>
                        </div>

                        {errorRows.length > 0 ? (
                            <div className={styles.errorList}>
                                <h3 className={styles.errorListTitle}>Validation Errors</h3>
                                <ul>
                                    {errorRows.map((err: any, i: number) => (
                                        <li key={i}>
                                            <strong>Row {err.row}:</strong> {err.message}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : (
                            <>
                                <div className={modalStyles.successBanner}>
                                    <FaCheckCircle aria-hidden="true" />
                                    <span>
                                        {newCount > 0
                                            ? `Ready to import ${newCount} new activit${newCount === 1 ? 'y' : 'ies'}${duplicateCount > 0 ? ` (${duplicateCount} duplicate(s) automatically skipped).` : '.'}`
                                            : `All ${duplicateCount} row(s) are already in your ledger (idempotent match).`}
                                    </span>
                                </div>
                                {validRows.length > 0 && (
                                    <div className={modalStyles.tableWrap}>
                                        <table className={modalStyles.modalTable}>
                                            <thead>
                                                <tr>
                                                    <th>Date</th>
                                                    <th>Symbol</th>
                                                    <th>Type</th>
                                                    <th style={{ textAlign: 'right' }}>Qty</th>
                                                    <th style={{ textAlign: 'right' }}>Price</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {validRows.slice(0, 8).map((r: any, idx: number) => (
                                                    <tr key={idx} className={r.isDuplicate ? styles.duplicateRow : undefined}>
                                                        <td>{r.Date}</td>
                                                        <td style={{ fontWeight: 700 }}>{r.Symbol || 'CASH'}</td>
                                                        <td>
                                                            {r.Type}
                                                            {r.isDuplicate ? ' (dup)' : ''}
                                                        </td>
                                                        <td style={{ textAlign: 'right' }}>{Number(r.Quantity).toFixed(4)}</td>
                                                        <td style={{ textAlign: 'right' }}>{Number(r.Price).toFixed(2)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                                {validRows.length > 8 && (
                                    <p className={modalStyles.fieldHint} style={{ textAlign: 'center' }}>
                                        Showing first 8 of {validRows.length} rows.
                                    </p>
                                )}
                            </>
                        )}
                    </>
                )}

                {step === 'IMPORTING' && (
                    <div className={modalStyles.loadingState}>
                        <FaSpinner className={modalStyles.spinner} aria-hidden="true" />
                        <p style={{ margin: 0 }}>Importing {newCount} new activities...</p>
                    </div>
                )}

                {step === 'SUCCESS' && (
                    <div className={styles.successState}>
                        <FaCheckCircle className={styles.successIcon} aria-hidden="true" />
                        <h3 className={styles.successTitle}>Import Complete</h3>
                        <p className={styles.successText}>
                            Added {importStats.count} new activit{importStats.count === 1 ? 'y' : 'ies'}
                            {importStats.skippedDuplicates > 0 ? ` and skipped ${importStats.skippedDuplicates} duplicate(s).` : '.'}
                        </p>
                    </div>
                )}
            </div>

            {!isBusy && (
                <div className={modalStyles.footer}>
                    {(step === 'REVIEW' || step === 'MAP_COLUMNS') && (
                        <button
                            type="button"
                            className={modalStyles.secondaryBtn}
                            onClick={() => {
                                setError(null);
                                setStep('UPLOAD');
                            }}
                        >
                            Choose Another File
                        </button>
                    )}
                    <div className={modalStyles.footerEnd}>
                        {step !== 'SUCCESS' && (
                            <button type="button" className={modalStyles.secondaryBtn} onClick={onClose}>
                                Cancel
                            </button>
                        )}
                        {step === 'UPLOAD' && (
                            <button
                                type="button"
                                className={modalStyles.primaryBtn}
                                onClick={handleUpload}
                                disabled={!file}
                            >
                                Detect &amp; Validate
                            </button>
                        )}
                        {step === 'MAP_COLUMNS' && (
                            <button
                                type="button"
                                className={modalStyles.primaryBtn}
                                onClick={handleApplyMapping}
                                disabled={!mapping.dateCol}
                            >
                                Validate Mapped Columns
                            </button>
                        )}
                        {step === 'REVIEW' && (
                            <button
                                type="button"
                                className={modalStyles.primaryBtn}
                                onClick={handleImport}
                                disabled={!validationResult?.valid}
                            >
                                {newCount > 0 ? `Import ${newCount} New` : 'Done (0 New)'}
                            </button>
                        )}
                        {step === 'SUCCESS' && (
                            <button
                                type="button"
                                className={modalStyles.primaryBtn}
                                onClick={() => onSuccess(importStats.count)}
                            >
                                Done
                            </button>
                        )}
                    </div>
                </div>
            )}
        </ModalOverlay>
    );
}
