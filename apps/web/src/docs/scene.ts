// The docs page's behaviour, kept apart from the markup: the phone menu as a sheet (focus kept inside, Escape closes), the search (Ctrl K, a static index fetched once, arrow keys), and
// the rail's highlight of the section in view. It only sets attributes and text, never a style and never HTML. The markup works without it: the sidebar is plain links in the flow.
import { moveIndex, pickActive } from './nav-math.ts';
import { search, snippet } from './search.ts';
import type { SearchEntry } from './types.ts';

export const INDEX_URL = '/docs/search-index.json';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const focusables = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);

function trap(root: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  const list = focusables(root);
  const first = list[0];
  const last = list[list.length - 1];
  if (first === undefined || last === undefined) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function startDocs(root: HTMLElement): () => void {
  const cleanups: (() => void)[] = [];
  const on = (target: Document | HTMLElement | Window | MediaQueryList, type: string, handler: (e: Event) => void, options?: AddEventListenerOptions): void => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };
  const side = root.querySelector<HTMLElement>('[data-docs-side]');
  const menuButton = root.querySelector<HTMLButtonElement>('[data-docs-menu]');
  const menuClose = root.querySelector<HTMLButtonElement>('[data-docs-menu-close]');
  const dialog = root.querySelector<HTMLElement>('[data-docs-search]');
  const input = root.querySelector<HTMLInputElement>('[data-docs-search-input]');
  const list = root.querySelector<HTMLElement>('[data-docs-search-list]');
  const status = root.querySelector<HTMLElement>('[data-docs-search-status]');
  const narrow = window.matchMedia('(max-width: 63.99rem)');
  root.setAttribute('data-docs-ready', '');
  cleanups.push(() => root.removeAttribute('data-docs-ready'));

  // ---- the menu sheet (phones and narrow windows)
  let menuOpen = false;
  const setMenu = (open: boolean, restore = true): void => {
    if (side === null || menuButton === null) return;
    menuOpen = open;
    side.setAttribute('data-open', open ? 'true' : 'false');
    menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.documentElement.toggleAttribute('data-docs-lock', open);
    if (open) {
      side.setAttribute('role', 'dialog');
      side.setAttribute('aria-modal', 'true');
      (menuClose ?? focusables(side)[0])?.focus();
    } else {
      side.removeAttribute('role');
      side.removeAttribute('aria-modal');
      if (restore) menuButton.focus();
    }
  };
  if (side !== null && menuButton !== null) {
    on(menuButton, 'click', () => setMenu(!menuOpen));
    if (menuClose !== null) on(menuClose, 'click', () => setMenu(false));
    on(side, 'click', (e) => {
      if (menuOpen && (e.target as HTMLElement).closest('a[href]') !== null) setMenu(false, false);
    });
    on(narrow, 'change', () => {
      if (menuOpen && !narrow.matches) setMenu(false, false);
    });
    cleanups.push(() => document.documentElement.removeAttribute('data-docs-lock'));
  }

  // ---- the search
  let index: SearchEntry[] | undefined;
  let loading: Promise<void> | undefined;
  let results: { entry: SearchEntry }[] = [];
  let active = -1;
  let searchOpen = false;
  let opener: HTMLElement | null = null;
  const load = (): Promise<void> => {
    loading ??= fetch(INDEX_URL, { credentials: 'omit' })
      .then((r) => (r.ok ? (r.json() as Promise<SearchEntry[]>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        index = data;
      })
      .catch(() => {
        loading = undefined;
        if (status !== null) status.textContent = 'The search could not load. The sidebar lists every page.';
      });
    return loading;
  };
  const paint = (): void => {
    if (list === null || input === null || status === null) return;
    list.replaceChildren();
    results.forEach(({ entry }, i) => {
      const item = document.createElement('li');
      item.id = `docs-hit-${i}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', i === active ? 'true' : 'false');
      const link = document.createElement('a');
      link.href = entry.path;
      link.tabIndex = -1;
      const where = document.createElement('span');
      where.className = 'docs-hit-page';
      where.textContent = entry.page;
      const title = document.createElement('span');
      title.className = 'docs-hit-title';
      title.textContent = entry.heading;
      const text = document.createElement('span');
      text.className = 'docs-hit-text';
      text.textContent = snippet(entry, input.value);
      link.append(where, title, text);
      item.append(link);
      list.append(item);
    });
    input.setAttribute('aria-expanded', results.length > 0 ? 'true' : 'false');
    if (active >= 0) input.setAttribute('aria-activedescendant', `docs-hit-${active}`);
    else input.removeAttribute('aria-activedescendant');
    active >= 0 ? document.getElementById(`docs-hit-${active}`)?.scrollIntoView({ block: 'nearest' }) : undefined;
  };
  const query = (): void => {
    if (input === null || status === null) return;
    const text = input.value.trim();
    if (text === '') {
      results = [];
      active = -1;
      status.textContent = 'Type to search. Arrow keys choose, Enter opens, Escape closes.';
      paint();
      return;
    }
    if (index === undefined) {
      status.textContent = 'Loading the search.';
      void load().then(query);
      return;
    }
    results = search(index, text).map((hit) => ({ entry: hit.entry }));
    active = results.length > 0 ? 0 : -1;
    status.textContent = results.length === 0 ? 'Nothing found. Try another word.' : `${results.length} ${results.length === 1 ? 'result' : 'results'}`;
    paint();
  };
  const setSearch = (open: boolean): void => {
    if (dialog === null || input === null) return;
    if (open === searchOpen) return;
    searchOpen = open;
    if (open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (menuOpen) setMenu(false, false);
      dialog.hidden = false;
      document.documentElement.setAttribute('data-docs-lock', '');
      input.value = '';
      query();
      input.focus();
      void load();
    } else {
      dialog.hidden = true;
      document.documentElement.removeAttribute('data-docs-lock');
      opener?.focus();
    }
  };
  if (dialog !== null && input !== null) {
    root.querySelectorAll<HTMLElement>('[data-docs-search-open]').forEach((button) => on(button, 'click', () => setSearch(true)));
    root.querySelectorAll<HTMLElement>('[data-docs-search-close]').forEach((button) => on(button, 'click', () => setSearch(false)));
    on(dialog, 'click', (e) => {
      if (e.target === dialog) setSearch(false);
    });
    on(input, 'input', query);
    on(dialog, 'keydown', (e) => {
      const event = e as KeyboardEvent;
      if (event.key === 'Escape') {
        event.preventDefault();
        setSearch(false);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        active = moveIndex(active, event.key === 'ArrowDown' ? 1 : -1, results.length);
        paint();
      } else if (event.key === 'Enter' && active >= 0 && results[active] !== undefined) {
        event.preventDefault();
        const target = results[active]?.entry.path ?? '';
        setSearch(false);
        window.location.assign(target);
      } else trap(dialog.querySelector<HTMLElement>('.docs-search-panel') ?? dialog, event);
    });
  }
  on(document, 'keydown', (e) => {
    const event = e as KeyboardEvent;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      setSearch(!searchOpen);
    } else if (event.key === 'Escape' && menuOpen && !searchOpen) {
      event.preventDefault();
      setMenu(false);
    } else if (menuOpen && side !== null && !searchOpen) trap(side, event);
  });

  // ---- the rail: the section in view
  const links = [...root.querySelectorAll<HTMLAnchorElement>('[data-docs-toc-link]')];
  const sections = links.map((link) => document.getElementById(link.getAttribute('data-docs-toc-link') ?? '')).filter((el): el is HTMLElement => el !== null);
  if (links.length > 0 && sections.length === links.length) {
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const at = pickActive(sections.map((s) => s.getBoundingClientRect().top), window.innerHeight * 0.3);
      links.forEach((link, i) => (i === at ? link.setAttribute('aria-current', 'location') : link.removeAttribute('aria-current')));
    };
    const schedule = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    on(window, 'scroll', schedule, { passive: true });
    on(window, 'resize', schedule);
    update();
    cleanups.push(() => window.cancelAnimationFrame(frame));
  }
  return () => cleanups.splice(0).reverse().forEach((fn) => fn());
}
