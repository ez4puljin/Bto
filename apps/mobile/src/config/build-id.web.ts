/** The page's own script, named by its content: every deploy of the browser copy has another. */
export const BUILD_ID =
  document.querySelector('script[src*="/_expo/static/"]')?.getAttribute('src') ?? 'dev';
