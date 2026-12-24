import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { Alert, EmptyState, EnvironmentBadge, Pagination, Spinner } from '../components/ui.jsx';
import { formatDate } from '../lib/format.js';

export function CompletedDocuments() {
  const [rows, setRows] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 1 });
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [error, setError] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    const qs = new URLSearchParams({ status: 'completed', sort: 'updated_at', order: 'desc', page, pageSize });
    if (term) qs.set('search', term);
    api
      .get(`/documents?${qs}`)
      .then((r) => {
        setRows(r.data);
        setPagination(r.pagination);
        setError(null);
      })
      .catch(setError);
  }, [term, page, pageSize]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Completed documents</h1>
          <p className="muted">Fully signed documents and their completion certificates.</p>
        </div>
      </div>
      <section className="card">
        <div className="toolbar">
          <input type="search" className="search-input" placeholder="Search completed documents" aria-label="Search completed documents" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {error && <Alert tone="danger">{error.message}</Alert>}
        {!rows ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <EmptyState title={term ? 'No completed documents match' : 'No completed documents yet'}>
            Documents appear here once every recipient has signed.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Document</th>
                  <th>Signatories</th>
                  <th>Completed</th>
                  <th>
                    <span className="sr-only">Downloads</span>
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
                    <td>{d.signer_count}</td>
                    <td>{formatDate(d.completed_at)}</td>
                    <td className="row-actions">
                      {d.has_signed_file ? (
                        <a className="btn btn-success btn-sm" href={`/api/documents/${d.id}/signed`}>
                          ↓ Signed PDF
                        </a>
                      ) : (
                        <span className="muted small">Retrieving…</span>
                      )}
                      {d.has_certificate && (
                        <a className="btn btn-ghost btn-sm" href={`/api/documents/${d.id}/certificate`}>
                          ↓ Certificate
                        </a>
                      )}
                      <Link className="btn btn-ghost btn-sm" to={`/documents/${d.id}?tab=preview`}>
                        Preview
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination.total > 0 && (
          <Pagination
            {...pagination}
            onPage={setPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          />
        )}
      </section>
    </div>
  );
}
