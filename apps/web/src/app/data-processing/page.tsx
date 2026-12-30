import { legalMetadata, LegalPage } from '@/legal/LegalPage';

export const metadata = legalMetadata('/data-processing');

export default function Page() {
  return <LegalPage path="/data-processing" />;
}
