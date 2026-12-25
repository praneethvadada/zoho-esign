import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { MY_DOCUMENTS_CHANGED } from '../lib/signing.js';
import { NotificationBell } from './NotificationBell.jsx';

/** How many documents are waiting for this user's signature. */
function usePendingSignatures() {
  const [pending, setPending] = useState(0);
  const location = useLocation();
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get('/me/signing')
        .then((r) => !cancelled && setPending(r.pending))
        .catch(() => {});
    load();
    window.addEventListener(MY_DOCUMENTS_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(MY_DOCUMENTS_CHANGED, load);
    };
  }, [location.pathname]);
  return pending;
}

function NavIcon({ d }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d={d} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Layout() {
  const { user, logout, can, zoho } = useAuth();
  const isAdmin = can('zoho:manage');
  // Staff manage documents; everyone else (e.g. employees) only signs what is sent to them.
  const isStaff = can('documents:read');
  const pending = usePendingSignatures();
  useEffect(() => {
    if (user.app_name) document.title = user.app_name;
  }, [user.app_name]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="28" height="28">
              <rect width="32" height="32" rx="8" fill="currentColor" />
              <path d="M9 21c3-1 4-9 7-9s1 7 4 7 2-3 3-3" stroke="white" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            </svg>
          </span>
          <span className="brand-name">{user.app_name || 'Document Signing'}</span>
        </Link>
        <nav className="nav" aria-label="Main">
          {isStaff && (
            <NavLink to="/" end className="nav-link">
              <NavIcon d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 4v4h6V4z" />
              Dashboard
            </NavLink>
          )}
          <NavLink to="/my-documents" className="nav-link">
            <NavIcon d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 6.5l3 3" />
            My documents
            {pending > 0 && (
              <span className="nav-count" aria-label={`${pending} waiting for your signature`}>
                {pending}
              </span>
            )}
          </NavLink>
          {can('documents:create') && (
            <NavLink to="/documents/upload" className="nav-link">
              <NavIcon d="M12 16V4M7 9l5-5 5 5M4 20h16" />
              Upload document
            </NavLink>
          )}
          {isStaff && (
            <NavLink to="/completed" className="nav-link">
              <NavIcon d="M5 12l4 4L19 6" />
              Completed
            </NavLink>
          )}
          {can('users:manage') && (
            <NavLink to="/settings/people" className="nav-link">
              <NavIcon d="M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 19v-1a4 4 0 0 0-3-3.9M16 3.1a3.5 3.5 0 0 1 0 6.8" />
              People
            </NavLink>
          )}
          {isAdmin && (
            <NavLink to="/settings/zoho" className="nav-link">
              <NavIcon d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              Zoho Sign settings
            </NavLink>
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="user-meta">
              <span className="user-name">{user.name}</span>
              <span className="user-role">{user.role}</span>
            </span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="main-column">
        {zoho?.is_test_mode && (
          <div className="env-banner" role="note">
            {isStaff ? (
              <>
                <strong>Test mode.</strong> Documents go through the Zoho Sign sandbox. They are watermarked and are <u>not legally binding</u>.
              </>
            ) : (
              <>
                <strong>Test mode.</strong> Documents signed here are for testing and are <u>not legally binding</u>.
              </>
            )}
          </div>
        )}
        {isStaff && zoho && !zoho.connected && (
          <div className="env-banner env-banner-warning" role="note">
            Zoho Sign is not connected, so documents cannot be sent for signature.{' '}
            {isAdmin ? <Link to="/settings/zoho">Connect Zoho Sign</Link> : 'Ask an administrator to connect it.'}
          </div>
        )}
        <header className="topbar">
          <div className="topbar-spacer" />
          <NotificationBell />
        </header>
        <main className="content" id="main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
