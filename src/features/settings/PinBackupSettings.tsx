import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { MAX_PIN_BACKUP_BYTES, parsePinBackup, serializePinBackup, type PinBackup, type PinImportMode } from '../../storage/pinBackup';
import { UNCATEGORIZED_GROUP_ID } from '../../types/state';

interface PinBackupSettingsProps {
  current: PinBackup;
  isReady: boolean;
  isSaving: boolean;
  onImport: (backup: PinBackup, mode: PinImportMode) => Promise<void>;
}

const actionClass = 'control-target px-2 text-[var(--foreground)] hover:text-[var(--foreground-strong)] disabled:opacity-50';

function describe({ pins, groups }: PinBackup) {
  const groupCount = groups.filter(({ id }) => id !== UNCATEGORIZED_GROUP_ID).length;
  return `${pins.length} ${pins.length === 1 ? 'pin' : 'pins'} and ${groupCount} ${groupCount === 1 ? 'group' : 'groups'}`;
}

export function PinBackupSettings({ current, isReady, isSaving, onImport }: PinBackupSettingsProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const previewAction = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const [backup, setBackup] = useState<PinBackup | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (isSaving) return;
    if (backup) {
      previewAction.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      importButton.current?.focus();
    }
  }, [backup, confirmReplace, isSaving]);

  function exportPins() {
    const blob = new Blob([serializePinBackup(current)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const download = document.createElement('a');
    const today = new Date();
    const date = today.toLocaleDateString('sv-SE');
    download.href = url;
    download.download = `new-tab-pins-${date}.json`;
    download.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function readBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;

    setBackup(null);
    setConfirmReplace(false);
    setStatus('');
    setError('');
    if (file.size > MAX_PIN_BACKUP_BYTES) {
      setError('Pin backups must be 10 MiB or smaller.');
      return;
    }
    setIsReading(true);
    try {
      const contents = await file.text().catch(() => {
        throw new Error('Could not read the pin backup.');
      });
      setBackup(parsePinBackup(contents));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read the pin backup.');
    } finally {
      setIsReading(false);
    }
  }

  function closePreview() {
    returnFocus.current = true;
    setConfirmReplace(false);
    setBackup(null);
    setError('');
  }

  async function applyBackup(mode: PinImportMode) {
    if (!backup) return;
    setError('');
    try {
      await onImport(backup, mode);
      closePreview();
      setStatus(mode === 'merge' ? 'Pin backup merged.' : 'Pin backup restored.');
    } catch {
      setError('Could not save the pin backup. Try again.');
    }
  }

  return (
    <section aria-labelledby="pin-backup-title">
      <h3 id="pin-backup-title" className="mb-4 border-b border-[var(--border)] pb-2 text-xs uppercase tracking-[0.24em] text-[var(--muted)]">Pin backup</h3>
      <div className="flex flex-wrap gap-x-4 text-xs">
        <button type="button" className={actionClass} disabled={!isReady || isSaving} onClick={exportPins}>Export pins</button>
        <button ref={importButton} type="button" className={actionClass} disabled={!isReady || isReading || isSaving} onClick={() => fileInput.current?.click()}>Import pins</button>
        <input ref={fileInput} id="pin-backup-file" hidden tabIndex={-1} type="file" accept=".json,application/json" onChange={readBackup} />
      </div>
      {backup && (
        <div className="mt-3 space-y-2 border-t border-[var(--border)] pt-3">
          <p className="text-xs" role="status">
            {confirmReplace
              ? `Replace your current ${describe(current)} with this backup containing ${describe(backup)}?`
              : `Backup contains ${describe(backup)}.`}
          </p>
          <div className="flex flex-wrap gap-x-3 text-xs">
            {confirmReplace ? (
              <button ref={previewAction} type="button" className={`${actionClass} text-[var(--accent-warm)]`} disabled={isSaving} onClick={() => void applyBackup('replace')}>Confirm replace</button>
            ) : (
              <>
                <button ref={previewAction} type="button" className={actionClass} disabled={isSaving} onClick={() => void applyBackup('merge')}>Merge</button>
                <button type="button" className={actionClass} disabled={isSaving} onClick={() => setConfirmReplace(true)}>Replace</button>
              </>
            )}
            <button type="button" className={actionClass} disabled={isSaving} onClick={closePreview}>Cancel</button>
          </div>
        </div>
      )}
      <p className="mt-2 text-xs text-[var(--muted)] empty:hidden" role="status">{isSaving ? 'Saving pins…' : status}</p>
      {error && <p className="mt-2 text-xs text-[var(--accent-warm)]" role="alert">{error}</p>}
    </section>
  );
}
