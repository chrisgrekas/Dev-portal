// Εξαγωγή του διαγράμματος workflow ως PNG. Όλα γίνονται στον browser.

const SCALE = 2; // διπλή ανάλυση, για έγγραφα και εκτύπωση
// Όρια καμβά: πιο μεγάλο διάγραμμα → μικρότερη ανάλυση, όχι κομμένη ή κενή εικόνα.
const MAX_SIDE = 16_000;
const MAX_AREA = 100_000_000;
// Το html-to-image δεν περνά το CSS στα σχήματα μέσα στα <svg> (βέλη, ρόμβοι): χωρίς αυτά βγαίνουν μαύρα.
const SVG_PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin'];

/**
 * Φωτογραφίζει ένα αντίγραφο του διαγράμματος (όχι αυτό της οθόνης), ώστε να βγαίνει ολόκληρο, χωρίς zoom,
 * χωρίς επιλεγμένο βήμα και πάντα με το ανοιχτό θέμα (.wf-export στο styles.css).
 * `box`: το κομμάτι του καμβά που έχει περιεχόμενο.
 */
export async function diagramToPng(stage: HTMLElement, box: { x: number; y: number; w: number; h: number }): Promise<Blob> {
  const copy = stage.cloneNode(true) as HTMLElement;
  copy.style.transform = `translate(${-box.x}px, ${-box.y}px)`;
  copy.querySelectorAll('.wf-handle, .wf-edge-draft').forEach((el) => el.remove());
  copy.querySelectorAll('.dim, .selected').forEach((el) => el.classList.remove('dim', 'selected'));
  copy.querySelectorAll('[marker-end]').forEach((el) => el.setAttribute('marker-end', el.getAttribute('marker-end')!.replace('-dim', '')));

  const frame = document.createElement('div');
  frame.className = 'wf-export';
  frame.style.width = `${box.w}px`;
  frame.style.height = `${box.h}px`;
  frame.append(copy);
  // πρέπει να είναι στη σελίδα για να πάρει τα CSS, αλλά να μη φαίνεται
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden';
  host.inert = true;
  host.setAttribute('aria-hidden', 'true');
  host.append(frame);

  const { toBlob } = await import('html-to-image');
  document.body.append(host);
  try {
    copy.querySelectorAll<SVGElement>('svg path, svg polygon').forEach((el) => {
      const css = getComputedStyle(el);
      for (const p of SVG_PROPS) el.style.setProperty(p, css.getPropertyValue(p));
    });
    const pixelRatio = Math.min(SCALE, MAX_SIDE / box.w, MAX_SIDE / box.h, Math.sqrt(MAX_AREA / (box.w * box.h)));
    const blob = await toBlob(frame, { width: box.w, height: box.h, pixelRatio, backgroundColor: '#ffffff' });
    if (!blob) throw new Error('Δεν δημιουργήθηκε η εικόνα.');
    return blob;
  } finally {
    host.remove();
  }
}
