/** Applies a stored theme choice before first paint, so the page doesn't flash
 * the wrong theme. With no stored choice, CSS follows prefers-color-scheme.
 * Must run as a blocking inline <script> in <head>. */
export const THEME_STORAGE_KEY = 'tracks-theme';

export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;}catch(e){}})();`;
