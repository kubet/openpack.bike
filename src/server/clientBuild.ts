// The client bundle's plugin. sjcl (the controllers' AES-CCM, ble/zwiftCrypto.ts) requires Node's
// "crypto" for entropy, in a try, and uses the browser's crypto.getRandomValues without it; Bun's
// browser target answered that require with its Node polyfill (crypto-browserify, with stream and
// buffer): 0.5 MB of every page load (17 % of main.js) that no browser ever ran. sjcl's require
// resolves to nothing here; any other "crypto" import builds as before.
import type { BunPlugin } from "bun";

export const noNodeCryptoForSjcl: BunPlugin = {
  name: "no-node-crypto-for-sjcl",
  setup(build) {
    build.onResolve({ filter: /^crypto$/ }, args => /[\\/]sjcl[\\/]/.test(args.importer) ? { path: "crypto", namespace: "no-node-crypto" } : undefined);
    build.onLoad({ filter: /.*/, namespace: "no-node-crypto" }, () => ({ contents: "module.exports = null;", loader: "js" }));
  },
};
