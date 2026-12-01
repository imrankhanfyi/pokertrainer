/**
 * Hand a JSON file to the user. iPhone home-screen apps can't reliably "download" a file, so use the
 * share sheet (Save to Files, AirDrop, Mail…) where available, and a normal download elsewhere.
 */
export async function shareJson(name: string, json: string, title: string): Promise<void> {
  try {
    const file = new File([json], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title });
      return;
    }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return; // user closed the share sheet
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
