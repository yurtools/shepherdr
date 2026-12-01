import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

// The native mocks and state belong to their own fixture process.
test('native remote role choices, account repair and targeted launch pass in isolation',()=>{
 const result=Bun.spawnSync([process.execPath,'test',fileURLToPath(new URL('../test/native/remote-role-choices.test.ts',import.meta.url))],{
  cwd:fileURLToPath(new URL('../',import.meta.url)),stdout:'pipe',stderr:'pipe'});
 if(result.exitCode)throw new Error(new TextDecoder().decode(result.stdout)+new TextDecoder().decode(result.stderr));
 expect(result.exitCode).toBe(0);
});
