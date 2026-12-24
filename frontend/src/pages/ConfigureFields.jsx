import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { PdfPage } from '../components/PdfPage.jsx';
import { Alert, Spinner, WizardSteps } from '../components/ui.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { FIELD_TYPES, FIELD_TYPE_BY_KEY, LETTER, signerColor } from '../lib/fields.js';
import { loadPdf, pageSizes } from '../lib/pdf.js';
import { useDocument } from '../lib/useDocument.js';

let keySeq = 0;
const newKey = () => `f-${++keySeq}`;
const MIN_SIZE = 8;
const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max));
const round2 = (n) => Math.round(n * 100) / 100;

export function ConfigureFields() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { document, error, loading } = useDocument(id);

  const [pdf, setPdf] = useState(null);
  const [sizes, setSizes] = useState(null);
  const [pdfError, setPdfError] = useState(null);
  const [wordPages, setWordPages] = useState(1);
  const [fields, setFields] = useState([]);
  const [activeSignerId, setActiveSignerId] = useState(null);
  const [armedType, setArmedType] = useState(null);
  const [selectedKey, setSelectedKey] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [pageWidth, setPageWidth] = useState(760);
  const columnRef = useRef(null);

  const isPdf = document?.original_mime_type === 'application/pdf';
  const assignable = useMemo(() => (document?.signers ?? []).filter((s) => s.action_type !== 'VIEW'), [document]);
  const colorOf = useCallback(
    (signerId) => signerColor(Math.max(0, (document?.signers ?? []).findIndex((s) => s.id === signerId))),
    [document],
  );

  // Initial state from the saved draft.
  useEffect(() => {
    if (!document) return;
    setFields(document.fields.map((f) => ({ ...f, key: newKey(), field_label: f.field_label ?? '', default_value: f.default_value ?? '' })));
    setActiveSignerId((cur) => cur ?? document.signers.find((s) => s.action_type !== 'VIEW')?.id ?? null);
    if (document.page_meta?.page_count && document.original_mime_type !== 'application/pdf') setWordPages(document.page_meta.page_count);
  }, [document]);

  // Load the PDF for rendering.
  useEffect(() => {
    if (!document || !isPdf) return undefined;
    let cancelled = false;
    loadPdf(`/api/documents/${id}/original?disposition=inline`)
      .then(async (doc) => {
        const s = await pageSizes(doc);
        if (!cancelled) {
          setPdf(doc);
          setSizes(s);
        }
      })
      .catch((err) => !cancelled && setPdfError(err.message));
    return () => {
      cancelled = true;
    };
  }, [document, isPdf, id]);

  // Fit pages to the available column width.
  useEffect(() => {
    const el = columnRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setPageWidth(Math.min(820, Math.max(320, Math.floor(entry.contentRect.width) - 4))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [document]);

  const pages = isPdf ? sizes : Array.from({ length: wordPages }, () => LETTER);

  const updateField = useCallback((key, patch) => {
    setFields((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch, field_position: { ...f.field_position, ...(patch.field_position ?? {}) } } : f)));
  }, []);

  const removeField = useCallback((key) => {
    setFields((prev) => prev.filter((f) => f.key !== key));
    setSelectedKey((k) => (k === key ? null : k));
  }, []);

  // Keyboard: arrows nudge, Delete removes, Escape cancels placement.
  useEffect(() => {
    function onKey(e) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'Escape') {
        setArmedType(null);
        setSelectedKey(null);
        return;
      }
      const field = fields.find((f) => f.key === selectedKey);
      if (!field || !pages) return;
      const page = pages[field.field_position.page];
      const step = e.shiftKey ? 10 : 1;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        const [dx, dy] = moves[e.key];
        const p = field.field_position;
        updateField(field.key, { field_position: { x: clamp(p.x + dx, 0, page.width - p.width), y: clamp(p.y + dy, 0, page.height - p.height) } });
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeField(field.key);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fields, selectedKey, pages, updateField, removeField]);

  if (loading) return <Spinner />;
  if (error) return <Alert tone="danger" title="Could not load the document">{error.message}</Alert>;
  if (!document.capabilities.can_edit) return <Navigate to={`/documents/${id}`} replace />;
  if (!document.signers.length) return <Navigate to={`/documents/${id}/signers`} replace />;

  function placeField(e, pageIndex, scale) {
    if (!armedType || !activeSignerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const page = pages[pageIndex];
    const { size } = FIELD_TYPE_BY_KEY[armedType];
    const x = clamp((e.clientX - rect.left) / scale - size.width / 2, 0, page.width - size.width);
    const y = clamp((e.clientY - rect.top) / scale - size.height / 2, 0, page.height - size.height);
    const key = newKey();
    setFields((prev) => [
      ...prev,
      { key, signer_id: activeSignerId, field_type: armedType, field_label: '', required: true, default_value: '', field_position: { page: pageIndex, x: round2(x), y: round2(y), ...size } },
    ]);
    setSelectedKey(key);
    if (!e.shiftKey) setArmedType(null);
  }

  function startPointer(e, field, mode, scale) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedKey(field.key);
    const start = { x: e.clientX, y: e.clientY };
    const orig = { ...field.field_position };
    const page = pages[orig.page];
    const onMove = (ev) => {
      const dx = (ev.clientX - start.x) / scale;
      const dy = (ev.clientY - start.y) / scale;
      if (mode === 'move') {
        updateField(field.key, { field_position: { x: round2(clamp(orig.x + dx, 0, page.width - orig.width)), y: round2(clamp(orig.y + dy, 0, page.height - orig.height)) } });
      } else {
        updateField(field.key, {
          field_position: { width: round2(clamp(orig.width + dx, MIN_SIZE, page.width - orig.x)), height: round2(clamp(orig.height + dy, MIN_SIZE, page.height - orig.y)) },
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  const checklist = assignable.map((s) => {
    const own = fields.filter((f) => f.signer_id === s.id);
    const ok = s.action_type === 'SIGN' ? own.some((f) => f.field_type === 'SIGNATURE') : own.length > 0;
    return { signer: s, ok, count: own.length, need: s.action_type === 'SIGN' ? 'a Signature field' : 'at least one field' };
  });
  const allOk = checklist.every((c) => c.ok);
  const selected = fields.find((f) => f.key === selectedKey);

  async function save(next) {
    setSaving(true);
    setSaveError(null);
    try {
      await api.put(`/documents/${id}/fields`, {
        ...(isPdf && sizes ? { pages: sizes } : {}),
        fields: fields.map((f) => ({
          signer_id: f.signer_id,
          field_type: f.field_type,
          field_label: f.field_label || undefined,
          required: f.required,
          default_value: f.field_type === 'TEXT' && f.default_value ? f.default_value : undefined,
          field_position: {
            page: f.field_position.page,
            x: round2(f.field_position.x),
            y: round2(f.field_position.y),
            width: round2(f.field_position.width),
            height: round2(f.field_position.height),
          },
        })),
      });
      toast.success('Fields saved');
      navigate(next);
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page page-wide">
      <WizardSteps current={2} />
      <div className="page-header">
        <div>
          <h1>Place fields</h1>
          <p className="muted">Pick a recipient and a field type, then click on the page where it should go. Drag to move; drag the corner to resize.</p>
        </div>
      </div>

      <div className="editor">
        <aside className="editor-panel editor-tools">
          <h2 className="panel-title">Recipient</h2>
          <div className="signer-picker" role="radiogroup" aria-label="Recipient for new fields">
            {assignable.map((s) => (
              <button
                type="button"
                role="radio"
                aria-checked={activeSignerId === s.id}
                key={s.id}
                className={`signer-option ${activeSignerId === s.id ? 'active' : ''}`}
                style={{ '--signer-color': colorOf(s.id) }}
                onClick={() => setActiveSignerId(s.id)}
              >
                <span className="swatch" aria-hidden="true" />
                <span className="signer-option-text">
                  <span>{s.recipient_name}</span>
                  <span className="muted small">{s.action_type === 'APPROVER' ? 'Approver' : 'Signer'}</span>
                </span>
              </button>
            ))}
          </div>

          <h2 className="panel-title">Add field</h2>
          <div className="palette">
            {FIELD_TYPES.map((t) => (
              <button
                type="button"
                key={t.type}
                className={`palette-item ${armedType === t.type ? 'active' : ''}`}
                aria-pressed={armedType === t.type}
                onClick={() => setArmedType((cur) => (cur === t.type ? null : t.type))}
                disabled={!activeSignerId}
              >
                <span className="palette-icon" aria-hidden="true">
                  {t.icon}
                </span>
                {t.label}
              </button>
            ))}
          </div>
          {armedType && <p className="hint">Click on a page to place the {FIELD_TYPE_BY_KEY[armedType].label.toLowerCase()} field. Hold Shift to place several. Press Esc to cancel.</p>}

          <h2 className="panel-title">Requirements</h2>
          <ul className="checklist">
            {checklist.map((c) => (
              <li key={c.signer.id} className={c.ok ? 'ok' : 'missing'}>
                <span aria-hidden="true">{c.ok ? '✓' : '!'}</span>
                <span>
                  {c.signer.recipient_name}: {c.ok ? `${c.count} field(s)` : `needs ${c.need}`}
                </span>
              </li>
            ))}
            {document.signers
              .filter((s) => s.action_type === 'VIEW')
              .map((s) => (
                <li key={s.id} className="ok muted">
                  <span aria-hidden="true">–</span>
                  <span>{s.recipient_name}: view only, no fields</span>
                </li>
              ))}
          </ul>
        </aside>

        <div className="editor-canvas" ref={columnRef}>
          {!isPdf && (
            <Alert tone="info" title="Word document">
              Zoho Sign converts Word files to PDF, so pages cannot be previewed here and positions are approximate (US Letter pages are assumed). For exact placement, upload a PDF.
              <label className="inline-label" style={{ marginTop: 8 }}>
                Number of pages
                <input type="number" min={1} max={200} value={wordPages} onChange={(e) => setWordPages(clamp(Number(e.target.value) || 1, 1, 200))} style={{ width: 80 }} />
              </label>
            </Alert>
          )}
          {pdfError && <Alert tone="danger" title="Could not display the PDF">{pdfError}</Alert>}
          {isPdf && !sizes && !pdfError && <Spinner label="Rendering pages…" />}
          {pages?.map((size, pageIndex) => (
            <div key={pageIndex} className="page-block">
              <div className="page-number">
                Page {pageIndex + 1} of {pages.length}
              </div>
              <PdfPage pdf={isPdf ? pdf : null} pageIndex={pageIndex} width={pageWidth} placeholderSize={size}>
                {(scale) => (
                  <div
                    className={`field-layer ${armedType ? 'field-layer-armed' : ''}`}
                    onClick={(e) => placeField(e, pageIndex, scale)}
                    onPointerDown={() => !armedType && setSelectedKey(null)}
                  >
                    {fields
                      .filter((f) => f.field_position.page === pageIndex)
                      .map((f) => {
                        const p = f.field_position;
                        const signer = document.signers.find((s) => s.id === f.signer_id);
                        return (
                          <div
                            key={f.key}
                            className={`placed-field ${selectedKey === f.key ? 'selected' : ''}`}
                            style={{ left: p.x * scale, top: p.y * scale, width: p.width * scale, height: p.height * scale, '--signer-color': colorOf(f.signer_id) }}
                            onPointerDown={(e) => startPointer(e, f, 'move', scale)}
                            onClick={(e) => e.stopPropagation()}
                            role="button"
                            tabIndex={0}
                            aria-label={`${FIELD_TYPE_BY_KEY[f.field_type].label} for ${signer?.recipient_name}`}
                            onFocus={() => setSelectedKey(f.key)}
                          >
                            <span className="placed-field-label">
                              {f.field_type === 'CHECKBOX' ? '' : `${FIELD_TYPE_BY_KEY[f.field_type].label}${f.required ? ' *' : ''}`}
                            </span>
                            {p.height * scale > 18 && f.field_type !== 'CHECKBOX' && <span className="placed-field-owner">{signer?.recipient_name}</span>}
                            <span className="resize-handle" onPointerDown={(e) => startPointer(e, f, 'resize', scale)} aria-hidden="true" />
                          </div>
                        );
                      })}
                  </div>
                )}
              </PdfPage>
            </div>
          ))}
        </div>

        <aside className="editor-panel editor-props">
          <h2 className="panel-title">Field properties</h2>
          {!selected ? (
            <p className="muted small">Select a field on the page to edit it. Fields: {fields.length}</p>
          ) : (
            <div className="stack-sm">
              <label className="field">
                <span className="field-label">Type</span>
                <select value={selected.field_type} onChange={(e) => updateField(selected.key, { field_type: e.target.value })}>
                  {FIELD_TYPES.map((t) => (
                    <option key={t.type} value={t.type}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Recipient</span>
                <select value={selected.signer_id} onChange={(e) => updateField(selected.key, { signer_id: Number(e.target.value) })}>
                  {assignable.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.recipient_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Label (optional)</span>
                <input value={selected.field_label} maxLength={100} onChange={(e) => updateField(selected.key, { field_label: e.target.value })} />
              </label>
              {selected.field_type === 'TEXT' && (
                <label className="field">
                  <span className="field-label">Default text</span>
                  <input value={selected.default_value} maxLength={255} onChange={(e) => updateField(selected.key, { default_value: e.target.value })} />
                </label>
              )}
              <label className="checkbox-row">
                <input type="checkbox" checked={selected.required} onChange={(e) => updateField(selected.key, { required: e.target.checked })} />
                Required
              </label>
              <fieldset className="coords">
                <legend className="field-label">Position (points from top-left)</legend>
                <label>
                  Page
                  <select
                    value={selected.field_position.page}
                    onChange={(e) => {
                      const pageIndex = Number(e.target.value);
                      const pg = pages[pageIndex];
                      const p = selected.field_position;
                      updateField(selected.key, { field_position: { page: pageIndex, x: clamp(p.x, 0, pg.width - p.width), y: clamp(p.y, 0, pg.height - p.height) } });
                    }}
                  >
                    {pages?.map((_, i) => (
                      <option key={i} value={i}>
                        {i + 1}
                      </option>
                    ))}
                  </select>
                </label>
                {['x', 'y', 'width', 'height'].map((k) => (
                  <label key={k}>
                    {k === 'width' ? 'W' : k === 'height' ? 'H' : k.toUpperCase()}
                    <input
                      type="number"
                      step="1"
                      min={k === 'width' || k === 'height' ? MIN_SIZE : 0}
                      value={Math.round(selected.field_position[k])}
                      onChange={(e) => updateField(selected.key, { field_position: { [k]: Math.max(0, Number(e.target.value) || 0) } })}
                    />
                  </label>
                ))}
              </fieldset>
              <button type="button" className="btn btn-danger-ghost" onClick={() => removeField(selected.key)}>
                Delete field
              </button>
            </div>
          )}
        </aside>
      </div>

      {saveError && <Alert tone="danger" title="Could not save the fields">{saveError}</Alert>}
      <div className="form-actions sticky-actions">
        <Link to={`/documents/${id}/signers`} className="btn btn-ghost">
          ← Recipients
        </Link>
        <span className="muted small">{allOk ? 'All recipients have their required fields.' : 'Some recipients still need fields.'}</span>
        <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => save(`/documents/${id}`)}>
          Save draft
        </button>
        <button type="button" className="btn btn-primary" disabled={saving || !allOk} onClick={() => save(`/documents/${id}/review`)}>
          {saving && <Spinner inline label="Saving" />}
          Save and review
        </button>
      </div>
    </div>
  );
}
