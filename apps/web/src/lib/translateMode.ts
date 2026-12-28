import { useSyncExternalStore } from 'react';

// «Διόρθωση μεταφράσεων»: όσο είναι ανοιχτή, το δεξί κλικ πιάνει όλα τα κείμενα του portal και όχι μόνο όσα λείπουν.
// Δεν αποθηκεύεται: κλείνει με την ανανέωση της σελίδας, ώστε να μη μείνει ανοιχτή κατά λάθος.
let on = false;
const listeners = new Set<() => void>();

export const getTranslateMode = () => on;
export function setTranslateMode(value: boolean) {
  on = value;
  listeners.forEach((l) => l());
}
export const useTranslateMode = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getTranslateMode);
