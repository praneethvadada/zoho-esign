import { useEffect, useRef, useState } from 'react';

/**
 * Renders one PDF page at a given CSS width. Children receive the scale
 * (CSS pixels per PDF point) so overlays can be positioned in points.
 */
export function PdfPage({ pdf, pageIndex, width, children, placeholderSize }) {
  const canvasRef = useRef(null);
  const [size, setSize] = useState(placeholderSize ?? null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!pdf) return undefined;
    let cancelled = false;
    let task;
    (async () => {
      try {
        const page = await pdf.getPage(pageIndex + 1);
        const base = page.getViewport({ scale: 1 });
        if (cancelled) return;
        setSize({ width: base.width, height: base.height });
        const scale = width / base.width;
        const viewport = page.getViewport({ scale });
        const dpr = window.devicePixelRatio || 1;
        const canvas = canvasRef.current;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        task = page.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        await task.promise;
      } catch (err) {
        if (!cancelled && err?.name !== 'RenderingCancelledException') setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageIndex, width]);

  const scale = size ? width / size.width : 1;
  const height = size ? size.height * scale : width * 1.294;

  return (
    <div className="pdf-page" style={{ width, height }} data-page={pageIndex}>
      {pdf ? <canvas ref={canvasRef} aria-label={`Page ${pageIndex + 1}`} /> : <div className="pdf-page-blank">Page {pageIndex + 1}</div>}
      {error && <div className="pdf-page-error">Could not render this page: {error}</div>}
      {size && children?.(scale, size)}
    </div>
  );
}

/** Simple read-only viewer for a whole PDF. */
export function PdfViewer({ pdf, width = 760 }) {
  if (!pdf) return null;
  return (
    <div className="pdf-viewer">
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <PdfPage key={i} pdf={pdf} pageIndex={i} width={width} />
      ))}
    </div>
  );
}
