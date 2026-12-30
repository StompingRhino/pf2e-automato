// Карточка ждёт числа действий, только если его есть где выбрать: снимок preCreate сверяется с pendingActions при любых mode.macro и mode.actions.
import { test } from "node:test";
import assert from "node:assert/strict";
globalThis.MutationObserver=class{observe(){}disconnect(){}};
globalThis.document={body:{},addEventListener(){},createElement:()=>({dataset:{},classList:{add(){}}})};
const R = "../scripts/";
const hooks={},settings={"mode.effect":"auto","mode.challenge":"auto","mode.apply":"button","mode.damage":"same","mode.zone":"auto","mode.limits":"auto","mode.reaction":"auto","mode.target":"auto",resumeMinutes:30,catalog:{bySource:{},bySlug:{mutilate:{v:1,label:"M",onUse:{targets:"selected",challenge:{statistic:"fortitude",dc:{source:"spell"},byDegree:{failure:[{condition:{slug:"sickened",value:1}}]}}}}}},yieldToAutomations:true};
globalThis.Hooks={on:(n,f)=>(hooks[n]??=[]).push(f),once(){},callAll(){}};
globalThis.game={user:{id:"gm",isActiveGM:true,isGM:true,targets:new Set()},users:[],combats:[],combat:null,actors:new Map(),settings:{get:(_m,k)=>settings[k]},i18n:{lang:"en",localize:k=>k,format:k=>k,has:()=>false},messages:{get:()=>null,contents:[]},modules:{get:()=>null},scenes:{get:()=>null,contents:[]},packs:{get:()=>null},pf2e:{ConditionManager:{conditions:new Map()}}};
globalThis.ui={notifications:{warn(){},info(){}}};globalThis.fromUuidSync=()=>null;globalThis.fromUuid=async()=>null;
globalThis.CONFIG={PF2E:{conditionTypes:{},Item:{documentClasses:{}}},Canvas:{},Dice:{rolls:[]}};
globalThis.foundry={data:{regionBehaviors:{RegionBehaviorType:class{}},fields:new Proxy({},{get:()=>class{}})},utils:{deepClone:o=>structuredClone(o),getProperty:(o,p)=>p.split(".").reduce((a,k)=>a?.[k],o)}};
const setDeep=(o,p,v)=>{const k=p.split("."),l=k.pop();k.reduce((a,x)=>a[x]??={},o)[l]=v};
const {MOD}=await import(R+"util.mjs"),use=await import(R+"use.mjs"),vc=await import(R+"builtin/variable-cast.mjs"),chat=await import(R+"chat.mjs");
use.init();
const item={type:"spell",uuid:"Actor.a.Item.s",name:"Mutilate",slug:"mutilate",_stats:{},flags:{},system:{slug:"mutilate",time:{value:"1 to 3"},target:{value:"1 creature"},traits:{value:[]},damage:{},defense:{save:{statistic:"fortitude",basic:false}},description:{value:"<p>The target attempts a @Check[fortitude] save.</p><p><strong>Failure</strong> The target is @UUID[Compendium.pf2e.conditionitems.Item.Sickened]{Sickened 1}.</p>"}}};
item._source={system:{...item.system,overlays:{}}};
globalThis.fromUuidSync=u=>u===item.uuid?item:null;
const mk=()=>{const m={id:"M",item,speaker:{},flags:{pf2e:{origin:{type:"spell",uuid:item.uuid,actor:"Actor.a",rollOptions:["origin:action:slug:cast-a-spell"]},context:{type:"spell-cast"}}},updateSource(d){for(const[k,v]of Object.entries(d))setDeep(this,k,v)}};return m};

test("awaitingActions снимка совпадает с кнопкой на карточке, а не с режимом макросов", () => {
  for (const macro of ["auto", "off"]) for (const actions of ["auto", "button", "off"]) {
    Object.assign(settings, { "mode.macro": macro, "mode.actions": actions });
    const m = mk();
    if (actions !== "off") vc.snapTargets(m);
    for (const f of hooks.preCreateChatMessage) f(m, {}, {}, "gm");
    const st = m.flags[MOD]?.use?.state;
    assert.ok(st, `${macro}/${actions}: снимок есть`);
    assert.equal(!!st.awaitingActions, actions !== "off", `${macro}/${actions}`);
    assert.equal(!!vc.pendingActions(m), actions !== "off", `${macro}/${actions}: кнопка`);
  }
});
