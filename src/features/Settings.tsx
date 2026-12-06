import { useEffect, useState } from 'react';
import { exportBackup, importBackup, summarizeBackup, validateBackup, type Backup } from '../data/backup';
import type { JsonObject, PatternStore } from '../data/store';
import { Board } from '../ui/Board';
import './settings.css';

export interface SettingsProps {
  store: PatternStore;
  preferences: JsonObject;
  onSave: (values: JsonObject) => Promise<void>;
  onRestore: () => Promise<void>;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

export function Settings({ store, preferences, onSave, onRestore }: SettingsProps) {
  const [values, setValues] = useState<JsonObject>(preferences);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [persistence, setPersistence] = useState('Checking…');
  const [estimate, setEstimate] = useState('');
  const [backup, setBackup] = useState<Backup | null>(null);
  useEffect(() => { setValues(preferences); }, [preferences]);
  async function refreshStorage() {
    try {
      if (!navigator.storage) { setPersistence('Not supported by this browser'); setEstimate(''); return; }
      setPersistence(navigator.storage.persisted ? (await navigator.storage.persisted() ? 'Granted' : 'Not granted') : 'Status unavailable');
      if (navigator.storage.estimate) {
        const result = await navigator.storage.estimate();
        setEstimate(result.usage === undefined ? 'Usage unavailable' : `${size(result.usage)} used${result.quota === undefined ? '' : ` of approximately ${size(result.quota)}`}`);
      }
    } catch (error) { setPersistence(`Unavailable: ${message(error)}`); }
  }
  useEffect(() => { void refreshStorage(); }, []);
  const set = (key: string, value: string | number | boolean) => setValues(previous => ({ ...previous, [key]: value }));
  async function save() {
    setBusy(true); setStatus('');
    try { await onSave(values); setStatus('Settings saved.'); } catch (error) { setStatus(`Could not save settings: ${message(error)}`); } finally { setBusy(false); }
  }
  async function requestPersistence() {
    setStatus('');
    try {
      if (!navigator.storage?.persist) { setPersistence('Not supported by this browser'); return; }
      const granted = await navigator.storage.persist();
      setPersistence(granted ? 'Granted' : 'Not granted');
      await refreshStorage();
    } catch (error) { setStatus(`Could not request persistent storage: ${message(error)}`); }
  }
  async function download() {
    setBusy(true); setStatus('');
    try {
      const json = await exportBackup(store);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = `pattern-chess-backup-${new Date().toISOString().slice(0, 10)}.json`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus('Backup downloaded. Store a copy somewhere safe.');
    } catch (error) { setStatus(`Could not export backup: ${message(error)}`); } finally { setBusy(false); }
  }
  async function chooseBackup(file: File | undefined) {
    setBackup(null); setStatus('');
    if (!file) return;
    setBusy(true);
    try { setBackup(await validateBackup(await file.text())); } catch (error) { setStatus(`Could not read backup: ${message(error)}`); } finally { setBusy(false); }
  }
  async function restore() {
    if (!backup) return;
    setBusy(true); setStatus('');
    let restored = false;
    try {
      await importBackup(store, backup, true);
      restored = true;
      setBackup(null);
      await onRestore();
      await refreshStorage();
      setStatus('Backup restored. Existing and imported exposure history were combined.');
    } catch (error) {
      setStatus(restored ? `Backup restored, but the view could not refresh: ${message(error)}. Reload the app.` : `Could not restore backup: ${message(error)}`);
    } finally { setBusy(false); }
  }
  const summary = backup && summarizeBackup(backup);
  return <section className="settings-view">
    <header className="settings-heading">
      <h1>Settings</h1>
      <p>Make the board your own and keep your progress safe.</p>
    </header>
    <section className="settings-section" aria-labelledby="settings-appearance">
      <div className="settings-section-heading">
        <h2 id="settings-appearance">Appearance and board</h2>
        <p>Choose how the interface and board look.</p>
      </div>
      <div className="settings-grid">
        <label>Interface <select value={String(values.appearance ?? 'system')} onChange={event => set('appearance', event.target.value)}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <label>Board <select value={String(values.palette ?? 'brown')} onChange={event => set('palette', event.target.value)}><option value="brown">Brown and cream</option><option value="blue">Blue</option></select></label>
        <label>Pieces <select value={String(values.pieceSet ?? 'cburnett')} onChange={event => set('pieceSet', event.target.value)}><option value="cburnett">Cburnett</option><option value="merida">Merida</option></select></label>
        <label>Animation <select value={String(values.animationMs ?? 200)} onChange={event => set('animationMs', Number(event.target.value))}><option value="0">Instant</option><option value="200">Normal</option><option value="400">Slow</option></select></label>
        <label className="settings-check"><input type="checkbox" checked={values.coordinates !== false} onChange={event => set('coordinates', event.target.checked)} /> Board coordinates</label>
      </div>
      <details className="settings-preview"><summary>Preview board appearance</summary><div className="board-area"><Board fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" disabled onMove={() => undefined} palette={values.palette === 'blue' ? 'blue' : 'brown'} pieceSet={values.pieceSet === 'merida' ? 'merida' : 'cburnett'} coordinates={values.coordinates !== false} animationMs={typeof values.animationMs === 'number' ? values.animationMs : 200} /></div></details>
    </section>
    <section className="settings-section" aria-labelledby="settings-training">
      <div className="settings-section-heading">
        <h2 id="settings-training">Training</h2>
        <p>Set your defaults for practice and reminders.</p>
      </div>
      <div className="settings-grid">
        <label>Default test batch size <input type="number" min="1" step="1" value={Number(values.testBatchSize ?? 20)} onChange={event => set('testBatchSize', Number(event.target.value))} /></label>
        <label>Remind after completed cycles (0 disables) <input type="number" min="0" step="1" value={Number(values.reminderInterval ?? 0)} onChange={event => set('reminderInterval', Number(event.target.value))} /></label>
        <label className="settings-check"><input type="checkbox" checked={values.showTimer !== false} onChange={event => set('showTimer', event.target.checked)} /> Show timer</label>
      </div>
      <button type="button" disabled={busy || !Number.isSafeInteger(values.testBatchSize ?? 20) || Number(values.testBatchSize ?? 20) < 1 || !Number.isSafeInteger(values.reminderInterval ?? 0) || Number(values.reminderInterval ?? 0) < 0} onClick={() => void save()}>Save settings</button>
    </section>
    <section className="settings-section" aria-labelledby="settings-storage">
      <div className="settings-section-heading">
        <h2 id="settings-storage">Storage and backups</h2>
        <p>Manage local storage and keep a separate copy of your progress.</p>
      </div>
      <div className="settings-storage-status">
        <p><strong>Persistent storage:</strong> {persistence}. {estimate}</p>
        <button type="button" disabled={busy} onClick={() => void requestPersistence()}>Request persistent storage</button>
      </div>
      <p className="settings-notice">Clearing browser data or losing this device can erase progress and exposure history. Persistence is not a backup; export a copy regularly. Unseen eligibility is limited to this device and restored backups.</p>
      <div className="settings-backup-actions">
        <button type="button" disabled={busy} onClick={() => void download()}>Export backup</button>
        <label className="settings-file">Choose backup to restore <input type="file" accept="application/json,.json" disabled={busy} onChange={event => { void chooseBackup(event.target.files?.[0]); event.target.value = ''; }} /></label>
      </div>
      {summary && <div className="settings-warning"><h3>Replace current progress?</h3><p>This backup contains {summary.sets} sets, {summary.cycles} cycles, {summary.tests} tests, {summary.attempts} attempts, {summary.positions} exposed positions and {summary.puzzles} puzzles. Restoring replaces current progress and settings; exposure history from both will be retained.</p><div className="settings-confirm-actions"><button type="button" disabled={busy} onClick={() => void restore()}>Confirm replacement</button><button type="button" disabled={busy} onClick={() => setBackup(null)}>Cancel</button></div></div>}
      <p className="settings-status" role="status" aria-live="polite">{status}</p>
    </section>
    <section className="settings-section" aria-labelledby="settings-install">
      <div className="settings-section-heading"><h2 id="settings-install">Install on iPhone</h2></div>
      <p>In Safari, open Share and choose Add to Home Screen. Download the packs your sets need, then check offline readiness before disconnecting. Keep a separate backup even when installed.</p>
    </section>
  </section>;
}
