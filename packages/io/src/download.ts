/** Hand `blob` to the browser as a download named `name` (call it inside a click). */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser has started reading by the next task; revoking earlier can cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Download `text` as a UTF-8 file named `name`. */
export function downloadText(name: string, text: string, type = 'application/json'): void {
  downloadBlob(name, new Blob([text], { type: `${type};charset=utf-8` }));
}
