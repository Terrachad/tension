/**
 * Where this project lives, set once in site.config.json and baked in at
 * build time: the source repository (linked from the page) and the public
 * address (share images, canonical link). Empty until they are known.
 */
declare const __REPO_URL__: string;
declare const __SITE_URL__: string;

export const REPO_URL: string = typeof __REPO_URL__ === 'string' ? __REPO_URL__ : '';
export const SITE_URL: string = typeof __SITE_URL__ === 'string' ? __SITE_URL__ : '';
