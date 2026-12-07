import {createClient as createSdkClient} from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
// All page features must use the same Auth client for the same project and key.
// The SDK still owns storage, session refresh, logout and authentication events.
const clients=new Map();
export function createClient(url,key,options) {
 if(options!==undefined)return createSdkClient(url,key,options);
 const id=String(url).replace(/\/$/,'')+'\n'+key;
 if(!clients.has(id))clients.set(id,createSdkClient(url,key));
 return clients.get(id);
}
