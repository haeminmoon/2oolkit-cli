/**
 * Imported first by the CLI entry points, before anything loads `ws`.
 *
 * `ws` tries to load two optional native add-ons with a plain `require`. They are not dependencies of this package,
 * so Node goes looking for them in every `node_modules` folder above the installation — up to the root of the disk,
 * where on Windows any user can create one. With these two variables set, `ws` does not look at all and uses its own
 * JavaScript implementation, which is what happens anyway when the add-ons are absent.
 */
process.env.WS_NO_BUFFER_UTIL = '1';
process.env.WS_NO_UTF_8_VALIDATE = '1';

export {};
