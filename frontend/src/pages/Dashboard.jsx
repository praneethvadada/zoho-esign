import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { Alert, EmptyState, EnvironmentBadge, Pagination, Spinner, StatusBadge } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { STATUS_META, formatDate, timeAgo } from '../lib/format.js';

const STAT_CARDS = [
  { key: 'total', label: 'Total documents', filter: '' },
  { key: 'draft', label: 'Drafts', filter: 'draft' },
  { key: 'sent_for_signature', label: 'Sent for signature', filter: 'sent', hint: 'All documents that have left draft' },
  { key: 'awaiting_signature', label: 'Awaiting signature', filter: 'awaiting_signature' },
  { key: 'partially_signed', label: 'Partially signed', filter: 'partially_signed' },
  { key: 'completed', label: 'Completed', filter: 'completed' },
  { key: 'declined', label: 'Declined', filter: 'declined' },
  { key: 'expired', label: 'Expired', filter: 'expired' },
];

const COLUMNS = [
  { key: 'id', label: 'ID', sortable: true },
  { key: 'document_name', label: 'Document', sortable: true },
  { key: 'signer_count', label: 'Signatories', sortable: true },
  { key: 'created_at', label: 'Created', sortable: true },
  { key: 'updated_at', label: 'Last updated', sortable: true },
  { key: 'document_status', label: 'Status', sortable: true },
];

export function Dashboard() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [stats, setStats] = useState(null);
  const [categories, setCategories] = useState([]);
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchInput, setSearchInput] = useState(params.get('search') || '');
  const abortRef = useRef(null);

  const query = {
    search: params.get('search') || '',
    status: params.get('status') || '',
    category: params.get('category') || '',
    sort: params.get('sort') || 'updated_at',
    order: params.get('order') || 'desc',
    page: Number(params.get('page') || 1),
    pageSize: Number(params.get('pageSize') || 10),
  };
  const queryKey = JSON.stringify(query);

  function update(patch, resetPage = true) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === '' || v === undefined || v === null) next.delete(k);
      else next.set(k, String(v));
    }
    if (resetPage && !('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  }

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const qs = new URLSearchParams(Object.entries(JSON.parse(queryKey)).filter(([, v]) => v !== '' && v !== null));
      const [list, s] = await Promise.all([api.get(`/documents?${qs}`, { signal: controller.signal }), api.get('/documents/stats', { signal: controller.signal })]);
      setRows(list.data);
      setPagination(list.pagination);
      setStats(s.data);
      setError(null);
    } catch (err) {
      if (err.name !== 'AbortError') setError(err);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [queryKey]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api.get('/documents/categories').then((r) => setCategories(r.data)).catch(() => {});
  }, []);

  // Debounced search.
  useEffect(() => {
    const t = setTimeout(() => {
      if (searchInput !== query.search) update({ search: searchInput.trim() });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  function sortBy(key) {
    const order = query.sort === key && query.order === 'asc' ? 'desc' : 'asc';
    update({ sort: key, order });
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Documents</h1>
          <p className="muted">Track every document you have sent for signature.</p>
        </div>
        {can('documents:create') && (
          <Link to="/documents/upload" className="btn btn-primary">
            + Upload document
          </Link>
        )}
      </div>

      <section className="stat-grid" aria-label="Summary">
        {STAT_CARDS.map((card) => (
          <button
            type="button"
            key={card.key}
            className={`stat-card ${query.status === card.filter ? 'stat-card-active' : ''} stat-${card.key}`}
            onClick={() => update({ status: card.filter })}
            title={card.hint}
            aria-pressed={query.status === card.filter}
          >
            <span className="stat-label">{card.label}</span>
            <span className="stat-value">{stats ? stats[card.key] : '–'}</span>
          </button>
        ))}
      </section>

      <section className="card">
        <div className="toolbar">
          <input
            type="search"
            className="search-input"
            placeholder="Search by name, ID or recipient email"
            aria-label="Search documents"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select aria-label="Filter by status" value={query.status} onChange={(e) => update({ status: e.target.value })}>
            <option value="">All statuses</option>
            <option value="sent">Sent for signature (any)</option>
            {Object.entries(STATUS_META).map(([value, meta]) => (
              <option key={value} value={value}>
                {meta.label}
              </option>
            ))}
          </select>
          <select aria-label="Filter by category" value={query.category} onChange={(e) => update({ category: e.target.value })}>
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {(query.status || query.category || query.search) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSearchInput('');
                setParams({}, { replace: true });
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {error && <Alert tone="danger" title="Could not load documents">{error.message}</Alert>}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                {COLUMNS.map((col) => (
                  <th key={col.key} aria-sort={query.sort === col.key ? (query.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="th-sort" onClick={() => sortBy(col.key)}>
                      {col.label}
                      <span className="sort-indicator" aria-hidden="true">
                        {query.sort === col.key ? (query.order === 'asc' ? '▲' : '▼') : ''}
                      </span>
                    </button>
                  </th>
                ))}
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="mono">#{d.id}</td>
                  <td>
                    <Link to={`/documents/${d.id}`} className="doc-link">
                      {d.document_name}
                    </Link>
                    <div className="cell-sub">
                      {d.category && <span>{d.category}</span>}
                      <EnvironmentBadge environment={d.zoho_environment} />
                    </div>
                  </td>
                  <td>
                    {d.signer_count === 0 ? (
                      <span className="muted">None</span>
                    ) : (
                      <span title={`${d.signed_count} of ${d.signer_count} completed`}>
                        {d.signer_count} <span className="muted">({d.signed_count} done)</span>
                      </span>
                    )}
                  </td>
                  <td title={formatDate(d.created_at)}>{formatDate(d.created_at, { withTime: false })}</td>
                  <td title={formatDate(d.updated_at)}>{timeAgo(d.updated_at)}</td>
                  <td>
                    <StatusBadge status={d.document_status} />
                  </td>
                  <td className="row-actions">
                    <Link to={`/documents/${d.id}`} className="btn btn-ghost btn-sm">
                      View
                    </Link>
                    <Link to={`/documents/${d.id}?tab=recipients`} className="btn btn-ghost btn-sm">
                      Track
                    </Link>
                    <a
                      href={`/api/documents/${d.id}/${d.has_signed_file ? 'signed' : 'original'}`}
                      className="btn btn-ghost btn-sm"
                      title={d.has_signed_file ? 'Download the signed PDF' : 'Download the original file'}
                    >
                      Download
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading && rows.length === 0 && <Spinner />}
          {!loading && rows.length === 0 && !error && (
            <EmptyState
              title={query.search || query.status || query.category ? 'No documents match these filters' : 'No documents yet'}
              action={
                can('documents:create') && !query.search && !query.status ? (
                  <Link to="/documents/upload" className="btn btn-primary">
                    Upload your first document
                  </Link>
                ) : null
              }
            >
              {query.search || query.status ? 'Try a different search or clear the filters.' : 'Upload a PDF or Word file to send it for signature.'}
            </EmptyState>
          )}
        </div>
        {pagination.total > 0 && (
          <Pagination {...pagination} onPage={(p) => update({ page: p }, false)} onPageSize={(n) => update({ pageSize: n })} />
        )}
      </section>
    </div>
  );
}
