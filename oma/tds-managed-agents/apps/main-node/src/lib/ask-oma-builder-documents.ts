/** The deliberately small document surface supported by Ask OMA Builder. */
const DOCUMENT_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/markdown",
  "message/rfc822",
  "text/csv",
  "application/json",
  "text/json",
]);

const DOCUMENT_EXTENSIONS = new Set(["pdf", "docx", "xlsx", "pptx", "md", "markdown", "eml", "csv", "json"]);

export function isAskOmaBuilderDocument(file: { filename: string; media_type: string }): boolean {
  if (DOCUMENT_TYPES.has(file.media_type.toLowerCase())) return true;
  const extension = file.filename.split(".").pop()?.toLowerCase();
  return !!extension && DOCUMENT_EXTENSIONS.has(extension);
}
