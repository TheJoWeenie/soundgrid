/** Resolve a file from `public/` against the Vite base so subpath deploys stay intact. */
export function assetUrl(path: string): string {
  const base = import.meta.env.BASE_URL || './';
  const clean = path.replace(/^\/+/, '').replace(/^\.\//, '');
  return base.endsWith('/') ? base + clean : base + '/' + clean;
}
