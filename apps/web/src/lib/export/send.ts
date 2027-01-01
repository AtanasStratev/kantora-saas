import 'server-only';
import { toPdf } from './pdf';
import { contentDisposition, type ReportTable } from './table';
import { toXlsx } from './xlsx';

const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;

export const fail = (status: number, message: string) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/** The table as a file to download; nothing is cached. */
export async function sendTable(table: ReportTable, format: 'xlsx' | 'pdf'): Promise<Response> {
  const body = format === 'xlsx' ? await toXlsx(table) : await toPdf(table, new Date());
  return new Response(body as BodyInit, {
    headers: {
      'Content-Type': MIME[format],
      'Content-Disposition': contentDisposition(table.fileName, format),
      'Cache-Control': 'no-store',
    },
  });
}
