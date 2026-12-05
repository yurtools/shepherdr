import { readFileSync } from 'node:fs';

// Execute the actual pure bridge cache with inert host inventories. The
// native module import is replaced, without importing or contacting Herdr.
export function nativeLiveBridge(read: (name: string) => any[]) {
  const source = readFileSync(new URL('../../lib/live.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  return new Function('liveAgents','livePanes','liveTerminals','liveSpaces',
    source + '\nreturn {agents,panes,terminals,spaces,inRender};')(
      () => read('agents'), () => read('panes'), () => read('terminals'), () => read('spaces'));
}
