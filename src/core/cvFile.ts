// Extract plain text from an uploaded CV file (PDF or DOCX) so it can be fed
// into the same skill extractor as pasted CV text. We never store the file or
// the extracted text — the caller uses the text in-memory and discards it.
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** True if the file looks like a PDF or DOCX we can read (by mimetype or name). */
export function isSupportedCvFile(filename: string, mimetype: string): boolean {
  const name = (filename || '').toLowerCase();
  return mimetype === PDF_MIME || mimetype === DOCX_MIME
    || name.endsWith('.pdf') || name.endsWith('.docx');
}

/** Pull readable text out of a CV file buffer. Throws on an unsupported type. */
export async function extractCvText(buf: Buffer, filename: string, mimetype: string): Promise<string> {
  const name = (filename || '').toLowerCase();
  const isPdf = mimetype === PDF_MIME || name.endsWith('.pdf');
  const isDocx = mimetype === DOCX_MIME || name.endsWith('.docx');

  if (isPdf) {
    const parser = new PDFParse({ data: buf });
    try {
      const r = await parser.getText();
      return cleanup(r.text);
    } finally {
      await parser.destroy();
    }
  }
  if (isDocx) {
    const r = await mammoth.extractRawText({ buffer: buf });
    return cleanup(r.value);
  }
  throw new Error('Filtypen støttes ikke. Last opp PDF eller DOCX.');
}

// Drop the "-- 1 of 2 --" page markers pdf-parse injects, and trim.
function cleanup(t: string): string {
  return (t || '').replace(/--\s*\d+\s+of\s+\d+\s*--/gi, ' ').replace(/\s+\n/g, '\n').trim();
}
