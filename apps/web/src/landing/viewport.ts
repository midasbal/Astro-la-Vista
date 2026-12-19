// The narrowest width the browser reports for the screen. A page that overflows sideways can make Chrome on Android report a window much wider than
// the screen (notes/62), so the width of the window, of the visual viewport and of the document are all asked, and the smallest is taken.
export const viewWidth = (): number => Math.min(window.innerWidth, window.visualViewport?.width ?? Infinity, document.documentElement.clientWidth || Infinity);
