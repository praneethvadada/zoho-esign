import { Fragment, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { MENU } from '../lib/menu.js';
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

export function Layout() {
  const auth = useAuth();
  const { user, logout, can, zoho, globalHas } = auth;
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  const isAdmin = can('zoho:manage');
  // Staff manage documents; everyone else (e.g. employees) only signs what is sent to them.
  const isStaff = can('documents:read');
  const pending = usePendingSignatures();
  useEffect(() => {
    if (user.app_name) document.title = user.app_name;
  }, [user.app_name]);

  return (
    <div className="app-shell">
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="28" height="28">
              <rect width="32" height="32" rx="8" fill="currentColor" />
              <path d="M9 21c3-1 4-9 7-9s1 7 4 7 2-3 3-3" stroke="white" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            </svg>
          </span>
          <span className="brand-name">{user.app_name || 'TRIVON PEOPLE'}</span>
        </Link>
        <button type="button" className="btn btn-ghost btn-sm menu-toggle" aria-expanded={open} aria-controls="main-menu" onClick={() => setOpen((o) => !o)}>
          Menu
        </button>
        <nav className="nav" id="main-menu" aria-label="Main">
          {MENU.map(({ group, items }) => {
            const shown = items.filter((i) => i.show(auth));
            return shown.length > 0 && (
              <Fragment key={group}>
                <div className="nav-group">{group}</div>
                {shown.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.end} className="nav-link">
                    {i.label}
                    {i.pending && pending > 0 && <span className="nav-count" aria-label={`${pending} waiting for your signature`}>{pending}</span>}
                  </NavLink>
                ))}
              </Fragment>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="user-meta">
              <span className="user-name">{user.name}</span>
              <span className="user-role">{{ hr: 'HR', admin: 'Administrator' }[user.role] ?? user.role}</span>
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
        {isStaff && globalHas('zoho_sign') && zoho && !zoho.connected && (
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
