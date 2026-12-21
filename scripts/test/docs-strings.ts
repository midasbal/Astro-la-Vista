// Shared by the docs tests: every string a page says, with its markup, for the scans.
import type { Block, DocsPage } from '../../apps/web/src/docs/types.ts';

export const DEV_SLUGS = ['architecture', 'contracts-and-deployments', 'the-exit-rule-in-code', 'verification', 'run-an-exit-sender', 'security-model'];

export function strings(page: DocsPage): string[] {
  const out: string[] = [page.nav, page.label, page.heading.text, page.lead, page.description];
  const block = (b: Block): void => {
    switch (b.kind) {
      case 'p': out.push(b.text); break;
      case 'list': out.push(...b.items); break;
      case 'steps': b.items.forEach((i) => out.push(i.title, i.text)); break;
      case 'callout': out.push(b.title, b.text); break;
      case 'stats': b.items.forEach((i) => out.push(i.label, i.value, i.unit ?? '', i.note ?? '')); break;
      case 'code': out.push(b.label, b.code); break;
      case 'records': b.items.forEach((i) => out.push(i.title, i.tag ?? '', i.text ?? '', ...(i.fields ?? []).flatMap((x) => [x.label, x.value]))); break;
      case 'cards': b.items.forEach((i) => out.push(i.title, i.text, i.href)); break;
      case 'diagram': out.push(b.caption); break;
      case 'source': out.push(b.note ?? ''); break;
      case 'tracks': b.items.forEach((t) => out.push(t.title, t.lead, ...t.points.flatMap((p) => [p.title, p.text]))); break;
    }
  };
  for (const section of page.sections) {
    out.push(section.title);
    section.blocks.forEach(block);
  }
  return out.filter((s) => s !== '');
}
