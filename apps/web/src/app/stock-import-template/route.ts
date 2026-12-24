import { getAppContext } from '@/lib/context';
import { stockTemplateXlsx } from '@/lib/import/template';

/** The empty template for importing the warehouse (ADR-0056). Signed-in users only. */
export async function GET() {
  await getAppContext();
  return new Response(stockTemplateXlsx() as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="kantora-shablon-sklad.xlsx"; filename*=UTF-8''${encodeURIComponent('Кантора-шаблон-склад.xlsx')}`,
      'Cache-Control': 'no-store',
    },
  });
}
