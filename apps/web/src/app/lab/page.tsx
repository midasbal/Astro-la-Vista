import type { Metadata } from 'next';
import { LabClient } from './LabClient.tsx';
import { parseState } from './options.ts';
import './fonts.css';
import './palettes.css';
import './lab.css';

// The design lab. A temporary page: it is not in the navigation, it is kept out of search indexes (this meta tag and the
// X-Robots-Tag header set in next.config.ts), and it goes away when the foundations are chosen. See notes/57 for how to remove it.
export const metadata: Metadata = { title: 'Design lab', robots: { index: false, follow: false } };

export default async function LabPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <LabClient initial={parseState(await searchParams)} />;
}
