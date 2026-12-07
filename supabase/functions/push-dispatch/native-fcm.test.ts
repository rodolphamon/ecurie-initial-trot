import {eligibleNativeAlert} from "./native-fcm.ts";
import {transportTTL} from "./delivery-policy.ts";
function check(ok:boolean,label:string){if(!ok)throw Error(label);}
Deno.test("Pilot only permits the five race categories",()=>{
 for(const category of ["confirmed","daily","before15","results","withdrawn"])check(eligibleNativeAlert(category,false),category);
 for(const category of ["private_news","general_news","private_comment","public_news","preflight_warning","engagement","unknown"])check(!eligibleNativeAlert(category,false),category);
 check(!eligibleNativeAlert("results",true),"diagnostic excluded");
});
Deno.test("Transport expiration and Paris quiet hours",()=>{
 const now=Date.parse("2026-12-07T21:29:30Z");
 check(transportTTL("2026-12-08T12:00:00Z","results",now)===30,"ends at 22:30 Paris");
 check(transportTTL("2026-12-08T12:00:00Z","results",now+30000)===0,"no overnight transport");
 check(transportTTL("2026-12-07T12:00:00Z","before15",now)===0,"expired");
});
