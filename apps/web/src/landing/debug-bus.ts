// A place for the scenes of the landing page to leave a few lines for the debug readout (/?scene=debug), so that the readout is one box with one tab.
// Nothing here is read unless the readout exists. Removed with the readout when the landing page is finished (notes/61, 62, 63).
export interface DebugNote {
  /** a few words for the tab */
  tab: string;
  /** lines for the open box */
  body: string;
}
export const debugNotes = new Map<string, DebugNote>();
