/** Κατεβάζει ένα blob ως αρχείο. Χαρακτήρες που δεν επιτρέπονται σε ονόματα αρχείων των Windows → «-». */
export function downloadBlob(name: string, ext: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[\\/:*?"<>|\s]+/g, '-')}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
