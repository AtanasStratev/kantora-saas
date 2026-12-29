'use client';

import { useEffect } from 'react';

declare global {
  interface Window {
    __kantoraFormsReady?: () => void;
  }
}

/** Says that the page is alive, so a form sent too early is sent now (early-submit.tsx). */
export function FormsReady() {
  useEffect(() => window.__kantoraFormsReady?.(), []);
  return null;
}
