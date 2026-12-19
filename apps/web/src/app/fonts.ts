import localFont from 'next/font/local';

// The three families of the site, self-hosted (files and licences in ../fonts). next/font gives each its @font-face rule with
// font-display: swap (the text is never invisible: a close system font shows until the file arrives, and the fallback is
// size-matched to it so the page does not jump), and preloads the files of the families the page uses.
// Each family is set as a custom property on <html>; tokens.css names the roles (display, body, mono) from them.
export const anybody = localFont({
  src: '../fonts/anybody/anybody-latin-wdth-normal.woff2',
  weight: '100 900',
  style: 'normal',
  declarations: [{ prop: 'font-stretch', value: '50% 150%' }],
  display: 'swap',
  variable: '--face-display',
  fallback: ['system-ui', 'sans-serif'],
});

export const schibsted = localFont({
  src: '../fonts/schibsted-grotesk/schibsted-grotesk-latin-wght-normal.woff2',
  weight: '400 900',
  style: 'normal',
  display: 'swap',
  variable: '--face-body',
  fallback: ['system-ui', 'sans-serif'],
});

export const plexMono = localFont({
  src: '../fonts/ibm-plex-mono/ibm-plex-mono-latin-400-normal.woff2',
  weight: '400',
  style: 'normal',
  display: 'swap',
  variable: '--face-mono',
  fallback: ['ui-monospace', 'monospace'],
});

/** The class names that put the three families on <html>. */
export const fontClasses = `${anybody.variable} ${schibsted.variable} ${plexMono.variable}`;
