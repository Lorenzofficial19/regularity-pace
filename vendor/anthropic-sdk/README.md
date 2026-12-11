# Anthropic TypeScript SDK, vendored

`sdk.mjs` is `@anthropic-ai/sdk` **1.20.0** bundled into one browser ES module, so the app needs no build step
and no CDN. It is only loaded when you read a roadbook photo (`src/claude.js` imports it on demand).
Licence: Apache-2.0 (`LICENSE`; `LICENSE-MIT` covers code from before 1.0.0).

Rebuild (any folder outside the app):

```bash
npm init -y && npm i @anthropic-ai/sdk@1.20.0 esbuild@0.25
echo "export { default, Anthropic } from '@anthropic-ai/sdk';" > entry.mjs
npx esbuild entry.mjs --bundle --format=esm --platform=browser --target=es2020 --minify --legal-comments=eof --outfile=sdk.mjs
```
