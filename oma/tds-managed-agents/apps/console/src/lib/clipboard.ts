/**
 * Copy text in both secure hosted consoles and on-prem HTTP deployments.
 * Browsers restrict navigator.clipboard to secure contexts, so fall back to
 * the user-gesture-compatible textarea route when it is unavailable/denied.
 */
export async function copyText(value: string): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("Clipboard is unavailable outside the browser");
  }

  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {
    // A permission denial can still succeed through the fallback below.
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const writeClipboardData = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", value);
    event.preventDefault();
  };
  document.addEventListener("copy", writeClipboardData);
  let copied: boolean;
  try {
    copied = document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", writeClipboardData);
    textarea.remove();
  }
  if (!copied) throw new Error("Browser denied clipboard access");
}
