import { DocsRoute, docsMetadata } from '../../../components/docs/route.tsx';

export const metadata = docsMetadata('quickstart');

export default function Page() {
  return <DocsRoute slug="quickstart" />;
}
