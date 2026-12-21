import { DocsRoute, docsMetadata } from '../../../components/docs/route.tsx';

export const metadata = docsMetadata('security-model');

export default function Page() {
  return <DocsRoute slug="security-model" />;
}
