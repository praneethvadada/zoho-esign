import { formatDate, timeAgo } from '../lib/format.js';

const TONES = {
  uploaded: 'neutral',
  sent: 'info',
  send_started: 'neutral',
  send_failed: 'danger',
  recipient_viewed: 'info',
  recipient_signed: 'success',
  recipient_approved: 'success',
  recipient_declined: 'danger',
  status_completed: 'success',
  status_declined: 'danger',
  status_expired: 'muted',
  status_recalled: 'muted',
  recalled: 'muted',
  signed_document_stored: 'success',
  certificate_stored: 'success',
};

function actorLabel(entry) {
  if (entry.performed_by_name) return entry.performed_by_name;
  if (entry.actor_type === 'recipient') return entry.actor_email || 'Recipient';
  if (entry.actor_type === 'zoho') return 'Zoho Sign';
  return 'System';
}

export function ActivityTimeline({ entries }) {
  if (!entries?.length) return <p className="muted">No activity yet.</p>;
  return (
    <ol className="timeline">
      {entries.map((entry) => (
        <li key={entry.id} className={`timeline-item timeline-${TONES[entry.activity_type] ?? 'neutral'}`}>
          <span className="timeline-dot" aria-hidden="true" />
          <div className="timeline-content">
            <p className="timeline-text">{entry.description}</p>
            <p className="timeline-meta">
              <span>{actorLabel(entry)}</span>
              <span aria-hidden="true"> · </span>
              <time dateTime={entry.created_at} title={formatDate(entry.created_at)}>
                {timeAgo(entry.created_at)}
              </time>
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
