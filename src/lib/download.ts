/** Browser download helper used by backup, CSV and Excel export. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke on the next tick so Safari has a chance to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadText(
  content: string,
  filename: string,
  mimeType = "text/plain;charset=utf-8",
): void {
  downloadBlob(new Blob([content], { type: mimeType }), filename);
}

export function downloadBytes(
  bytes: Uint8Array,
  filename: string,
  mimeType = "application/octet-stream",
): void {
  const copy = new Uint8Array(bytes);
  downloadBlob(new Blob([copy], { type: mimeType }), filename);
}
