/**
 * Downloads answer only to our own pages (ASVS 3.5.3): a link or a picture on another site must
 * not start one with the cookies of the person. Browsers send the header; scripts of ours and the
 * tests, which do not, have no foreign cookies to abuse.
 */
export const refuseOtherSite = (req: Request): Response | null =>
  ['cross-site', 'same-site'].includes(req.headers.get('sec-fetch-site') ?? '')
    ? new Response('Файлът се сваля само от страниците на програмата.', {
        status: 403,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    : null;
