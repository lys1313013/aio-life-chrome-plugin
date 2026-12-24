// The unpacked extension cannot load files outside its own directory.
// Only the mobile preset drawings are shared. Names and IDs always come from the API.
import {readFileSync, writeFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const source = new URL('../../aio-life-mobile/src/pages/goods/services/wardrobe/garment-preview.ts', import.meta.url);
const input = readFileSync(source, 'utf8');
const start = input.indexOf('function garmentPreview(');
if (start < 0 || !input.includes('const headings:') || !input.includes('const garments:')) {
  throw new Error('请核对 mobile 的衣物图案导出方式');
}
const drawings = stripTypeScriptTypes(input.slice(start), {mode: 'transform'}).replace(/[ \t]+$/gm, '').trim();
const script = `// Generated from mobile garment-preview.ts by scripts/sync-wardrobe-art.mjs.
(function () {
  'use strict';
  const iconSource = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  globalThis.wardrobePreview = (item, isGroup) => item.preset === true
    ? garmentPreview(item, item.icon, isGroup) : '';

${drawings}
})();
`;
writeFileSync(new URL('../capture/wardrobe-art.generated.js', import.meta.url), script);
