import { legalMetadata, LegalPage } from '@/legal/LegalPage';

export const metadata = legalMetadata('/terms');

export default function Page() {
  return <LegalPage path="/terms" />;
}
