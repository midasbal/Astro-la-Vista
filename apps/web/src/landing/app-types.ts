// The small types the app pages' pure modules and their kit share (a .ts file, so the scripts and the tests can read it without the components).
export type Tone = 'quiet' | 'alarm' | 'unread' | 'back' | 'none';

/** One figure of a summary: a label, the value (in the number face; a word such as "Not read" is set smaller), an optional unit and a line of words with its mark. */
export interface StatView {
  id: string;
  label: string;
  value: string;
  unit?: string;
  state: Tone;
  text: string;
}
