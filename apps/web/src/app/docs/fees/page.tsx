import { DocsRoute, docsMetadata } from '../../../components/docs/route.tsx';

export const metadata = docsMetadata('fees');

export default function Page() {
  return <DocsRoute slug="fees" />;
}
