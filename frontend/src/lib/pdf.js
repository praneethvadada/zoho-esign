/**
 * pdf.js is large, so it is loaded on demand (only the field editor and the
 * preview tab need it).
 */
let pdfjsPromise;

function getPdfjs() {
  pdfjsPromise ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return pdfjsPromise;
}

/** Fetch a PDF from the API (cookie-authenticated) and open it with pdf.js. */
export async function loadPdf(url) {
  const [pdfjsLib, res] = await Promise.all([getPdfjs(), fetch(url, { credentials: 'same-origin' })]);
  if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : `Could not load the PDF (${res.status})`);
  const data = new Uint8Array(await res.arrayBuffer());
  return pdfjsLib.getDocument({ data }).promise;
}

/** Page sizes in PDF points (respecting page rotation), indexed from 0. */
export async function pageSizes(pdf) {
  const sizes = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    sizes.push({ width: Math.round(vp.width * 100) / 100, height: Math.round(vp.height * 100) / 100 });
  }
  return sizes;
}
