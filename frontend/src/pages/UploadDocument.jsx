import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { uploadWithProgress } from '../api/client.js';
import { Alert, Spinner, WizardSteps } from '../components/ui.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatBytes } from '../lib/format.js';

const MAX_MB = 20;
const ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function baseName(name) {
  return name.replace(/\.(pdf|docx?|DOCX?|PDF)$/, '');
}

export function UploadDocument() {
  const navigate = useNavigate();
  const toast = useToast();
  const inputRef = useRef(null);
  const [items, setItems] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);

  function addFiles(fileList) {
    const next = [];
    const problems = [];
    for (const file of fileList) {
      if (!/\.(pdf|docx?)$/i.test(file.name)) problems.push(`${file.name}: only PDF, DOC and DOCX files are supported`);
      else if (file.size > MAX_MB * 1024 * 1024) problems.push(`${file.name}: larger than ${MAX_MB} MB`);
      else next.push({ key: `${file.name}-${file.size}-${file.lastModified}`, file, document_name: baseName(file.name), description: '', category: '' });
    }
    setError(problems.length ? problems.join('. ') : null);
    setItems((prev) => [...prev, ...next.filter((n) => !prev.some((p) => p.key === n.key))].slice(0, 10));
  }

  function updateItem(key, patch) {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (!items.length || items.some((i) => !i.document_name.trim())) return;
    const form = new FormData();
    items.forEach((i) => form.append('files', i.file, i.file.name));
    form.append('metadata', JSON.stringify(items.map((i) => ({ document_name: i.document_name.trim(), description: i.description.trim(), category: i.category.trim() }))));
    setProgress(0);
    setError(null);
    try {
      const res = await uploadWithProgress('/documents/upload', form, setProgress);
      const created = res.data;
      if (created.length === 1) {
        toast.success('Document uploaded. Now add the recipients.');
        navigate(`/documents/${created[0].id}/signers`);
      } else {
        toast.success(`${created.length} drafts created. Open each one to add recipients.`);
        navigate('/?status=draft');
      }
    } catch (err) {
      setError(err.message);
      setProgress(null);
    }
  }

  const uploading = progress !== null;

  return (
    <div className="page page-narrow">
      <WizardSteps current={0} />
      <div className="page-header">
        <div>
          <h1>Upload document</h1>
          <p className="muted">PDF, DOC or DOCX, up to {MAX_MB} MB each. Several files create one draft each.</p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="stack">
        <div
          className={`dropzone ${dragOver ? 'dropzone-active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            addFiles(e.dataTransfer.files);
          }}
        >
          <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <p>
            <strong>Drag files here</strong> or{' '}
            <button type="button" className="link-btn" onClick={() => inputRef.current?.click()}>
              browse
            </button>
          </p>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {error && <Alert tone="danger">{error}</Alert>}

        {items.map((item) => (
          <fieldset key={item.key} className="card upload-item" disabled={uploading}>
            <legend className="sr-only">{item.file.name}</legend>
            <div className="upload-item-head">
              <span className="file-pill">{item.file.name.split('.').pop().toUpperCase()}</span>
              <span className="upload-file-name">{item.file.name}</span>
              <span className="muted">{formatBytes(item.file.size)}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setItems((p) => p.filter((i) => i.key !== item.key))}>
                Remove
              </button>
            </div>
            {/\.docx?$/i.test(item.file.name) && (
              <p className="hint">Word files are converted to PDF by Zoho Sign. You can place fields, but the page preview is not available for Word files.</p>
            )}
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Document name *</span>
                <input value={item.document_name} maxLength={255} required onChange={(e) => updateItem(item.key, { document_name: e.target.value })} />
              </label>
              <label className="field">
                <span className="field-label">Category</span>
                <input value={item.category} maxLength={100} placeholder="e.g. Contracts, HR" onChange={(e) => updateItem(item.key, { category: e.target.value })} />
              </label>
              <label className="field field-wide">
                <span className="field-label">Description</span>
                <textarea rows={2} maxLength={2000} value={item.description} onChange={(e) => updateItem(item.key, { description: e.target.value })} />
              </label>
            </div>
          </fieldset>
        ))}

        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={() => navigate('/')} disabled={uploading}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!items.length || uploading || items.some((i) => !i.document_name.trim())}>
            {uploading ? (
              <>
                <Spinner inline label="Uploading" /> Uploading… {progress}%
              </>
            ) : items.length > 1 ? (
              `Upload ${items.length} documents`
            ) : (
              'Upload and continue'
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
