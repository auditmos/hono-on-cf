/**
 * Vite's `?raw` suffix imports a file's text. Tests use it to read repository
 * files, which `node:fs` can't reach inside workerd. `tsconfig.json`'s `types`
 * has no `vite/client`, which would declare it.
 */
declare module "*?raw" {
	const content: string;
	export default content;
}
