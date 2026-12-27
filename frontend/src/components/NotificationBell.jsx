import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { timeAgo } from '../lib/format.js';

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const ref = useRef(null);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    try {
      const res = await api.get('/notifications?limit=15');
      setItems(res.data);
      setUnread(res.unreadCount);
    } catch {
      /* the bell is non-critical */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const onClick = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function openItem(item) {
    setOpen(false);
    if (!item.is_read) await api.post(`/notifications/${item.id}/read`).catch(() => {});
    load();
    // A request to sign goes to My documents (the recipient may not be able to open the document itself).
    if (item.link) navigate(item.link);
    else if (item.type === 'signature_requested') navigate('/my-documents');
    else if (item.document_id) navigate(`/documents/${item.document_id}`);
  }

  async function markAll() {
    await api.post('/notifications/read-all').catch(() => {});
    load();
  }

  return (
    <div className="bell" ref={ref}>
      <button
        type="button"
        className="icon-btn"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          if (!open) load();
        }}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <div className="bell-header">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button type="button" className="link-btn" onClick={markAll}>
                Mark all as read
              </button>
            )}
          </div>
          {items.length > 0 && (
            <button type="button" className="link-btn bell-all" onClick={() => { setOpen(false); navigate('/notifications'); }}>
              See all
            </button>
          )}
          {items.length === 0 ? (
            <p className="bell-empty">You’re all caught up.</p>
          ) : (
            <ul className="bell-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button type="button" className={`bell-item ${item.is_read ? '' : 'bell-item-unread'}`} onClick={() => openItem(item)}>
                    <span className="bell-item-title">{item.title}</span>
                    <span className="bell-item-message">{item.message}</span>
                    <span className="bell-item-time">{timeAgo(item.created_at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
