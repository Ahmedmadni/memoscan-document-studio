import { Capacitor } from "@capacitor/core";

export function reviewedTextBytes(text: string) {
  // Reject malformed UTF-16 instead of silently substituting a replacement character.
  if (/[\uD800-\uDFFF]/u.test(text)) throw new Error("Invalid Unicode");
  return new TextEncoder().encode(text);
}

function assertCurrent(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Review superseded", "AbortError");
}

export async function exportReviewedText(text: string, title: string, signal?: AbortSignal) {
  assertCurrent(signal);
  const bytes = reviewedTextBytes(text);
  const name = "Waraqah-reviewed-page.txt";
  if (Capacitor.isNativePlatform()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([
      import("@capacitor/filesystem"),
      import("@capacitor/share"),
    ]);
    assertCurrent(signal);
    const path = "reviewed-text/" + crypto.randomUUID() + "/" + name;
    // Base64 preserves the exact UTF-8 bytes without newline/Unicode normalization.
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const result = await Filesystem.writeFile({
      directory: Directory.Cache,
      path,
      data: btoa(binary),
      recursive: true,
    });
    // Native cache writes cannot be cancelled. Never open a new share sheet
    // using a review that was revoked while the write was pending.
    if (signal?.aborted) {
      try {
        await Filesystem.deleteFile({ directory: Directory.Cache, path });
      } catch {
        // Best-effort cache cleanup must not allow obsolete sharing.
      }
      assertCurrent(signal);
    }
    await Share.share({ title, dialogTitle: title, files: [result.uri] });
  } else {
    const url = URL.createObjectURL(new Blob([bytes], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  }
}
