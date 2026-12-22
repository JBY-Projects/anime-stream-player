# Vendored playback library

`hls-1.7.5.min.js` is the unmodified `dist/hls.min.js` from the official npm
package `hls.js@1.7.5`:
https://registry.npmjs.org/hls.js/-/hls.js-1.7.5.tgz

Upstream: https://github.com/video-dev/hls.js

The upstream license is retained as `hls-LICENSE.txt`; bundled dependency
notices are also preserved in the JavaScript build. This local build removes
the CDN dependency from online and offline playback. When updating it, update
both player pages, the explicit public asset route, the offline shell asset
list/cache version, and the browser fixture tests.
