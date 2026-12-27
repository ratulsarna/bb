import { PROMPT_ATTACHMENT_MAX_BYTES } from "@bb/domain/prompt-attachment-limits";
import { escapeHtmlText } from "@bb/text-utils";

interface MessageClipboardPayload {
  version: 1;
  text: string;
  imageUrl: string;
}

const MESSAGE_CLIPBOARD_KEYS: ReadonlySet<string> = new Set([
  "version",
  "text",
  "imageUrl",
]);

function parseMessageClipboardPayload(
  value: unknown,
): MessageClipboardPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!MESSAGE_CLIPBOARD_KEYS.has(key)) return null;
  }
  const { version, text, imageUrl } = record;
  if (
    version !== 1 ||
    typeof text !== "string" ||
    text.length < 1 ||
    text.length > 100000 ||
    typeof imageUrl !== "string" ||
    imageUrl.length === 0 ||
    imageUrl.length > 4096
  ) {
    return null;
  }
  return { version: 1, text, imageUrl };
}

export function buildMessageClipboardHtml(
  text: string,
  imageUrl: string,
): string {
  const payload = JSON.stringify({ version: 1, text, imageUrl });
  return `<meta name="bb-message" content="${escapeHtmlText(payload)}"><pre>${escapeHtmlText(text)}</pre><img src="${escapeHtmlText(imageUrl)}">`;
}

export function readMessageClipboardHtml(html: string) {
  if (html.length > 1000000) return null;
  const document = new DOMParser().parseFromString(html, "text/html");
  const metadata = document.querySelector('meta[name="bb-message"]');
  const raw = metadata?.getAttribute("content");
  if (!raw) return null;
  try {
    const parsed = parseMessageClipboardPayload(JSON.parse(raw));
    if (parsed === null) return null;
    const image = new URL(parsed.imageUrl);
    if (
      image.origin !== window.location.origin ||
      !["http:", "https:"].includes(image.protocol) ||
      image.username ||
      image.password
    )
      return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function readMessageClipboardImage(
  imageUrl: string,
  signal: AbortSignal,
): Promise<File> {
  const response = await fetch(imageUrl, {
    signal,
    credentials: "same-origin",
    redirect: "error",
  });
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (!response.ok || !type?.startsWith("image/") || !response.body)
    throw new Error("Copied image unavailable");
  if (
    Number(response.headers.get("content-length")) > PROMPT_ATTACHMENT_MAX_BYTES
  )
    throw new Error("Copied image exceeds 35 MB");
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PROMPT_ATTACHMENT_MAX_BYTES)
        throw new Error("Copied image exceeds 35 MB");
      chunks.push(Uint8Array.from(value));
    }
  } finally {
    await reader.cancel();
  }
  if (size === 0) throw new Error("Copied image is empty");
  const url = new URL(imageUrl);
  const path = url.searchParams.get("path") ?? url.pathname;
  const name = path.split("/").at(-1) || "copied-image";
  return new File(chunks, name, { type });
}
