import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';

/** Load one document (with signers and fields). */
export function useDocument(id) {
  const [document, setDocument] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const res = await api.get(`/documents/${id}`);
      setDocument(res.data);
      setError(null);
      return res.data;
    } catch (err) {
      setError(err);
      return null;
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    reload();
  }, [reload]);

  return { document, setDocument, error, loading, reload };
}
