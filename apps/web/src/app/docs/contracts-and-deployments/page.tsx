import { DocsRoute, docsMetadata } from '../../../components/docs/route.tsx';

export const metadata = docsMetadata('contracts-and-deployments');

export default function Page() {
  return <DocsRoute slug="contracts-and-deployments" />;
}
