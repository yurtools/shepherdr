import {test} from 'bun:test';
import {fileURLToPath} from 'node:url';
test('native remote Chat send/retry and terminal transitions run in isolation',()=>{
 const result=Bun.spawnSync([process.execPath,'test',fileURLToPath(new URL('../test/native/remote-chat-delivery.test.ts',import.meta.url))],{cwd:fileURLToPath(new URL('../',import.meta.url)),stdout:'pipe',stderr:'pipe'});
 if(result.exitCode)throw new Error(new TextDecoder().decode(result.stdout)+new TextDecoder().decode(result.stderr));
});
