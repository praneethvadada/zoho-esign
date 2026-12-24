/** Field types offered in the editor. Sizes are PDF points (1/72 inch). */
export const FIELD_TYPES = [
  { type: 'SIGNATURE', label: 'Signature', icon: '✍', size: { width: 150, height: 40 } },
  { type: 'INITIALS', label: 'Initials', icon: 'AB', size: { width: 60, height: 30 } },
  { type: 'FULL_NAME', label: 'Full name', icon: 'Aa', size: { width: 160, height: 20 } },
  { type: 'EMAIL', label: 'Email', icon: '@', size: { width: 180, height: 20 } },
  { type: 'DATE', label: 'Date signed', icon: '📅', size: { width: 100, height: 20 } },
  { type: 'TEXT', label: 'Text', icon: 'T', size: { width: 160, height: 20 } },
  { type: 'CHECKBOX', label: 'Checkbox', icon: '☑', size: { width: 14, height: 14 } },
];

export const FIELD_TYPE_BY_KEY = Object.fromEntries(FIELD_TYPES.map((f) => [f.type, f]));

/** Distinct, colour-blind-friendly hues for recipients (labels always shown too). */
export const SIGNER_COLORS = ['#3a4fd7', '#c2410c', '#0f766e', '#a21caf', '#b45309', '#0369a1', '#be123c', '#4d7c0f'];

export function signerColor(index) {
  return SIGNER_COLORS[index % SIGNER_COLORS.length];
}

/** US Letter in points: used as the page size for Word files, which cannot be rendered in the browser. */
export const LETTER = { width: 612, height: 792 };
