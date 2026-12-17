import { getAppContext } from '@/lib/context';
import { assetTemplateXlsx } from '@/lib/import/template';

/** The empty template for importing assets (ADR-0036). Signed-in users only. */
export async function GET() {
  await getAppContext();
  return new Response(assetTemplateXlsx() as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="kantora-shablon-aktivi.xlsx"; filename*=UTF-8''${encodeURIComponent('Кантора-шаблон-активи.xlsx')}`,
      'Cache-Control': 'no-store',
    },
  });
}
