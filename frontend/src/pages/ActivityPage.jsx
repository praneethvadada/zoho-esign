import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { ActivityTimeline } from '../components/ActivityTimeline.jsx';
import { Alert, Spinner, StatusBadge } from '../components/ui.jsx';
import { useDocument } from '../lib/useDocument.js';

export function ActivityPage() {
  const { id } = useParams();
  const { document, error } = useDocument(id);
  const [entries, setEntries] = useState(null);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    api
      .get(`/documents/${id}/activity`)
      .then((r) => setEntries(r.data))
      .catch(setLoadError);
  }, [id]);

  const err = error || loadError;
  if (err) return <Alert tone="danger" title="Could not load the activity">{err.message}</Alert>;

  return (
    <div className="page page-narrow">
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/signing">Documents</Link> <span aria-hidden="true">/</span> <Link to={`/documents/${id}`}>#{id}</Link> <span aria-hidden="true">/</span> <span>Activity</span>
      </nav>
      <div className="page-header">
        <div>
          <h1 className="title-with-badges">
            Signing activity {document && <StatusBadge status={document.document_status} />}
          </h1>
          <p className="muted">{document?.document_name} · complete audit trail, newest first</p>
        </div>
      </div>
      <section className="card">{entries ? <ActivityTimeline entries={entries} /> : <Spinner />}</section>
    </div>
  );
}
