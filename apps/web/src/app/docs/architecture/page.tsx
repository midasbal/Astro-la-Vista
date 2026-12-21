import { DocsRoute, docsMetadata } from '../../../components/docs/route.tsx';

export const metadata = docsMetadata('architecture');

export default function Page() {
  return <DocsRoute slug="architecture" />;
}
