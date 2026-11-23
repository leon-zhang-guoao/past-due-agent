import { marked } from "marked";
import { chromium } from "playwright-core";
import { markdownToEmailHtml } from "./node-schedule-notifications.js";

/** Print the same safe Markdown HTML used by email with Chromium's PDF engine. */
export async function createResponsePdf(markdown: string): Promise<Buffer> {
  let widestTable = 0;
  for (const token of marked.lexer(markdown)) {
    if (token.type === "table" && "header" in token) widestTable = Math.max(widestTable, token.header.length);
  }
  const wide = widestTable > 8;
  const landscape = widestTable > 5;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { margin: 14mm; }
    html, body { margin: 0; padding: 0; color: #1f2937; }
    body { font-family: Arial, "Noto Sans CJK SC", sans-serif; }
    .pdf-document > div { max-width: none !important; padding: 0 !important; }
    .pdf-document table { width: 100% !important; max-width: none !important; table-layout: auto !important; }
    .pdf-document th, .pdf-document td { overflow-wrap: anywhere !important; word-break: normal !important; }
    .pdf-document thead { display: table-header-group; }
    .pdf-document tr, .pdf-document pre { break-inside: avoid; }
    .pdf-document h1, .pdf-document h2, .pdf-document h3 { break-after: avoid; }
    .pdf-document p, .pdf-document li { orphans: 2; widows: 2; }
  </style></head><body><main class="pdf-document">${markdownToEmailHtml(markdown)}</main></body></html>`;

  const browser = await chromium.launch({
    headless: true,
    ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}),
    args: process.env.OMA_PDF_CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox"] : [],
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(html, { waitUntil: "load" });
    const pdf = await page.pdf({
      format: wide ? "A3" : "A4",
      landscape,
      printBackground: true,
      preferCSSPageSize: false,
      margin: { top: "14mm", right: "14mm", bottom: "14mm", left: "14mm" },
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
