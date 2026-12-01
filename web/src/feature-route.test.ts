import {expect,test} from 'bun:test';
import {featureRoute,parseFeatureRoute,agentTabChat} from '../shared/feature-route';
import {screenOf,screenOfUrl,urlOf} from './nav';
const alpha={machine:'alpha',owner:'core-a',space:'sp1',id:'same-id'},beta={...alpha,machine:'beta',owner:'core-b'};
test('Feature route is independent of terminal and tab; same bare IDs and owner replacement cannot share route',()=>{
 const key=featureRoute(alpha);
 expect(parseFeatureRoute(key)).toEqual(alpha);expect(key).not.toBe(featureRoute(beta));expect(key).not.toBe(featureRoute({...alpha,owner:'core-new'}));
 expect(parseFeatureRoute('f:alpha:core-a:other/sp1:id')).toBeNull();expect(agentTabChat(key)).toBe(true);
});
test('URL carries exact selected Feature and view across reload, not a terminal address',()=>{
 const key=featureRoute(alpha),base:any={place:'alpha/sp1',task:null,tab:'chat',sheet:null,viewer:null,settings:null,search:false,drawer:false,photo:null,adding:false,archived:null};
 const screen=screenOf({...base,term:key,tabView:{[key]:'terminal'}}),url=urlOf(screen,false,'/');
 expect(new URL(url,'http://localhost').searchParams.get('feature')).toBe(key);
 expect(screenOfUrl(url.split('?')[1],true,()=> 'chat')).toMatchObject({place:'alpha/sp1',term:key,tabView:{[key]:'terminal'}});
 expect(urlOf(screenOf({...base,term:'t:alpha/t3'}),false,'/')).not.toContain('feature');
});
