import { legalMetadata, LegalPage } from '@/legal/LegalPage';

export const metadata = legalMetadata('/privacy');

export default function Page() {
  return <LegalPage path="/privacy" />;
}
