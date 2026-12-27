import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [zoho, setZoho] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadZohoStatus = useCallback(async () => {
    try {
      const res = await api.get('/zoho-sign/connection-status');
      setZoho(res.data);
    } catch {
      setZoho(null);
    }
  }, []);

  useEffect(() => {
    // Signers have no account: the public signing pages never ask who is logged in.
    if (/^\/sign(\/|$)/.test(window.location.pathname)) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    api
      .get('/auth/me')
      .then((res) => !cancelled && setUser(res.data))
      .catch(() => !cancelled && setUser(null))
      .finally(() => !cancelled && setLoading(false));
    const onExpired = () => setUser(null);
    window.addEventListener('auth:expired', onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener('auth:expired', onExpired);
    };
  }, []);

  useEffect(() => {
    if (user) loadZohoStatus();
  }, [user, loadZohoStatus]);

  const login = useCallback(async (email, password) => {
    const res = await api.post('/auth/login', { email, password });
    setUser(res.data);
    return res.data;
  }, []);

  const loginWithCode = useCallback(async (email, code) => {
    const res = await api.post('/auth/otp/verify', { email, code });
    setUser(res.data);
  }, []);

  /** After something that changes the menu, e.g. a feature switch. */
  const refreshUser = useCallback(async () => setUser((await api.get('/auth/me')).data), []);

  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => {});
    setUser(null);
  }, []);

  const value = useMemo(() => {
    const can = (permission) =>
      Boolean(user?.permissions?.some((p) => p === permission || p.startsWith(`${permission}:`)));
    const has = (feature) => Boolean(user?.features?.includes(feature));
    const ownHas = (feature) => Boolean(user?.own_features?.includes(feature));
    const globalHas = (feature) => Boolean(user?.global_features?.includes(feature));
    return { user, loading, login, loginWithCode, refreshUser, logout, can, has, ownHas, globalHas, isHr: can('hr:manage'), zoho, refreshZoho: loadZohoStatus };
  }, [user, loading, login, loginWithCode, refreshUser, logout, zoho, loadZohoStatus]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
