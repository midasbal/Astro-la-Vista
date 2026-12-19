'use client';

import { useState, type MouseEvent } from 'react';
import { Mark } from './Mark.tsx';
import { Specimen } from './Specimen.tsx';
import { BUTTONS, MARKS, MODES, PALETTES, READS, TYPES, VIEWS, find, labHref, toQuery, type LabState, type Option } from './options.ts';

type SwitchKey = 'palette' | 'type' | 'mark' | 'mode' | 'view' | 'button' | 'read';

/**
 * The design lab: a full-screen layer over the site's plain page, so that the lab can use the whole width without touching the site's layout.
 * Each choice is a real link (the address carries the whole state), and a click only repaints and rewrites the address without a reload.
 */
export function LabClient({ initial }: { initial: LabState }) {
  const [state, setState] = useState<LabState>(initial);

  const change = (patch: Partial<LabState>) => (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // let a new tab open the link
    event.preventDefault();
    const next = { ...state, ...patch };
    setState(next);
    window.history.replaceState(null, '', labHref(next));
  };
  const link = (patch: Partial<LabState>) => ({ href: labHref({ ...state, ...patch }), onClick: change(patch) });
  const one = (key: SwitchKey, id: string): Partial<LabState> => {
    switch (key) {
      case 'palette':
        return { palette: id };
      case 'type':
        return { type: id };
      case 'mark':
        return { mark: id };
      case 'mode':
        return { mode: id };
      case 'view':
        return { view: id };
      case 'button':
        return { button: id };
      case 'read':
        return { read: id };
    }
  };

  const group = (label: string, key: SwitchKey, list: readonly Option[], chips = false) => (
    <div className="lab-group" role="group" aria-label={label}>
      <p className="lab-group-title">{label}</p>
      <div>
        {list.map((o) => (
          <a key={o.id} className="lab-opt" aria-current={state[key] === o.id ? 'true' : undefined} {...link(one(key, o.id))}>
            {chips ? (
              <span className="lab-chip" data-p={o.id} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            ) : null}
            {key === 'palette' || key === 'type' || key === 'mark' ? <b>{o.id.toUpperCase()}</b> : null} {o.name}
          </a>
        ))}
      </div>
    </div>
  );

  const palette = find(PALETTES, state.palette);
  const type = find(TYPES, state.type);
  const mark = find(MARKS, state.mark);
  const button = find(BUTTONS, state.button);
  const read = find(READS, state.read);

  return (
    <main className="lab-root" data-palette={state.palette} data-type={state.type} data-mode={state.mode} data-button={state.button} data-read={state.read}>
      <p className="lab-bar">
        Design lab. This page is not part of the site and will be removed. It shows specimen text, not live data.
      </p>

      <div className="lab-stage">
        <section className="lab-marks" aria-label="Wordmark and favicon">
          <p className="lab-cap">
            Wordmark {mark.id}, {mark.name}, in {type.name}. {mark.note}
          </p>
          <div className="lab-sizes">
            <Mark type={state.type} mark={state.mark} kind="word" className="lab-w-l" />
            <Mark type={state.type} mark={state.mark} kind="word" className="lab-w-m" />
            <Mark type={state.type} mark={state.mark} kind="word" className="lab-w-s" />
          </div>
          <div className="lab-favs">
            <Mark type={state.type} mark={state.mark} kind="icon" className="lab-fav lab-fav-16" />
            <Mark type={state.type} mark={state.mark} kind="icon" className="lab-fav lab-fav-32" />
            <Mark type={state.type} mark={state.mark} kind="icon" className="lab-fav lab-fav-180" />
            <span className="lab-cap">Favicon at 16, 32 and 180 pixels (the ring is thicker at 16 and 32 only)</span>
          </div>
          <div className="lab-tabs" aria-label="Browser tab mock">
            {(['dark', 'light'] as const).map((tone) => (
              <div key={tone} className="lab-tabstrip" data-tone={tone}>
                <span className="lab-tab lab-tab-on">
                  <Mark type={state.type} mark={state.mark} kind="icon" className="lab-fav lab-fav-16" />
                  <span className="lab-tab-title">Astro la Vista</span>
                  <i className="lab-tab-x" aria-hidden="true" />
                </span>
                <span className="lab-tab">
                  <i className="lab-tab-blank" aria-hidden="true" />
                  <span className="lab-tab-title">Stellar Expert</span>
                </span>
                <span className="lab-tab">
                  <i className="lab-tab-blank" aria-hidden="true" />
                  <span className="lab-tab-title">Blend docs</span>
                </span>
              </div>
            ))}
          </div>
          <ul className="lab-compare">
            {MARKS.map((o) => (
              <li key={o.id}>
                <a aria-current={state.mark === o.id ? 'true' : undefined} aria-label={`Wordmark ${o.id}, ${o.name}`} {...link({ mark: o.id })}>
                  <span className="lab-compare-n">{o.id}</span>
                  <Mark type={state.type} mark={o.id} kind="word" className="lab-w-m" />
                  <span className="lab-compare-name">{o.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        {state.view !== 'phone' ? (
          <section className="lab-view" aria-label="Desktop specimen">
            <p className="lab-cap">Desktop frame</p>
            <Specimen type={state.type} mark={state.mark} width="desk" />
          </section>
        ) : null}
        {state.view !== 'desk' ? (
          <section className="lab-view" aria-label="Phone specimen">
            <p className="lab-cap">Phone frame, 390 pixels</p>
            <Specimen type={state.type} mark={state.mark} width="phone" />
          </section>
        ) : null}
      </div>

      {state.panel === 'min' ? (
        <a className="lab-panel-open" {...link({ panel: 'open' })}>
          Lab switches
        </a>
      ) : (
        <aside className="lab-panel" aria-label="Lab switches">
          <div className="lab-panel-head">
            <b>Lab switches</b>
            <a className="lab-opt" {...link({ panel: 'min' })}>
              Collapse
            </a>
          </div>
          {group('Palette', 'palette', PALETTES, true)}
          {group('Mode', 'mode', MODES)}
          {group('Type', 'type', TYPES)}
          {group('Wordmark', 'mark', MARKS)}
          {group('View', 'view', VIEWS)}
          {group('Primary button', 'button', BUTTONS)}
          {group('Docs reading', 'read', READS)}
          <p className="lab-note">
            <b>
              Palette {palette.id.toUpperCase()}, type {type.id.toUpperCase()}, wordmark {mark.id}.
            </b>{' '}
            {palette.note} {type.note} {button.note} {read.note}
          </p>
          <p className="lab-url">?{toQuery(state)}</p>
        </aside>
      )}
    </main>
  );
}
