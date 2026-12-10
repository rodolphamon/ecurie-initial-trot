// Service Worker de l'application Écurie Initial.
// Cache minimal ; aucun contenu privé conservé volontairement en cache.
const CACHE='ei-app-shell-v27';
const WORKER_VERSION='20261210-push-v27';
// Chrome charge les ressources d'une notification avant de la publier.
// Incorporer le badge pour que l'affichage ne dépende pas de ce téléchargement.
const NOTIFICATION_BADGE='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgBAMAAAAQtmoLAAAAMFBMVEXuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhIRyEXJAAAAEHRSTlMAESIzRFVmd4iZqrvM3e7/dpUBFQAAA0NJREFUeNrtl01oE0EUx/+7m7T1o5CCFARb09SeLG1pEQSLRurFk0U8ig16EQQV6knRVjyJgr3oSU3xIOKlvXqQVooBQaxFEKmSaBEsLc0G+5GkTfI8zG6yu/Oy2fVY+i6z++a9mX0z83tvFtiRbS3qqE+Hhs+mp0eH5iafMzxa9Wev6Os+Q6Ccvxiay4aB2sYRALehRXQoaU+jD5GQtP7H2+cEdMOjGPUY8XHDwfNmqykiIprxvqgHiIgWfSxrGgC++XA4AgBtPvZ5gojor3d7jSgxRT4O0276inrKenfoXgwB/XnvDq/DAJSn3h16RCT/mQ0U23Jckg02x+tiAIClSbmzhWSZNI83d/SuMQ49mCUiolKIcZiV7TcRFA85xj7ITLCKveLhF5ME6plBnmFAPMSZzjPMDGG3EKZk+zwCjhAsaUYTjJdmxStlAGTN71xiDyUREU3btSeEdoxxMLoGGXiIwtW4oqIjY5ixMMlEdG3YtbuEtsKn6tyFebtDh2ieMzN0ibFidm3cPFFMjeE2SNGNEyXzoKSFadJinu1sEOivNXI1RpY5tJpQyNLKOMQwUj2EEdm+CEXk7S2O7ZTssIE68bBm3S4THmbv5829+cjM0MiEMGjyH3WpfBYpmJAXbBXPaK+L5tzPSlcJAbE6+er8b9q1exhCVNvJc4x1SjRj1fmf5CAvE9Ik8x91Vh4rIepdqavAQj5nvHaGpS5HGesWWmMBtd8y/9McPCYhQzGZKzttqoDHKIYNOQtA6ooMD2YuC9OFgwCgvn03KqUGBwxd1kJyIVcLnoJBiAhhv70AMfDQusF/DgCCqSyTGhy1rV60CwC0qZItgdZxIURbyllYjdOXmvBsmRUyDC1O+VDN4rkq4CklEJygkiOjV/hPl2U8SFT68eokjqaIXjhuAn2A7jzvSaWX9BS0+8PA+36v94qOBzoRJarfNSrakBJp7xvoBYDEMTcHpb2vN9LWpIQUY13o5XmXTzh085NjsZYvupjve+jc8cLjsIv9aUd2XXlzI+xywVJu3QOQTunpDGVAejKZzLhezO4QfX8y4P1X6ip9OOvn5ne4OOzrphhcjvqyxxUf9ioALTi983e+7eUfqECeGB07MM8AAAAASUVORK5CYII=';
// Le cache facultatif ne doit pas laisser une mise à jour en installation
// ou en activation indéfiniment si le stockage du navigateur se bloque.
function optionalWork(work,ms=3000){
  let timer;
  return Promise.race([Promise.resolve().then(work).catch(()=>{}),
    new Promise(resolve=>{timer=setTimeout(resolve,ms)})]).finally(()=>clearTimeout(timer));
}
self.addEventListener('message',event=>{
  if(event.data?.type==='ei-push-worker-info'&&event.ports?.[0])
    event.ports[0].postMessage({version:WORKER_VERSION});
});
self.addEventListener('install',event=>{
  // Un échec du cache hors ligne ou d'une icône ne doit pas empêcher
  // l'installation du correctif de réception Push.
  event.waitUntil(Promise.all([self.skipWaiting(),optionalWork(async()=>{
      const cache=await caches.open(CACHE);
      await Promise.allSettled(['./','manifest.webmanifest','icon-ei-original-192.png?v=20261201logo','notification-ei-badge.png'].map(url=>cache.add(url)));
  })]));
});
self.addEventListener('activate',event=>{
  event.waitUntil(Promise.all([optionalWork(()=>self.clients.claim()),optionalWork(async()=>{
    for(const k of await caches.keys())if(k.startsWith('ei-app-')&&k!==CACHE)await caches.delete(k);
  })]));
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET'||new URL(event.request.url).origin!==self.location.origin)return;
  // Pas de cache des comptes privés, des requêtes Supabase ou des paramètres.
  const url=new URL(event.request.url);
  if(url.pathname.includes('/application/connexion/')||url.pathname.includes('/application/administration/')||
     url.pathname.includes('/application/mes-chevaux/')||url.pathname.includes('/application/tribune/')||
     url.pathname.includes('/application/notifications/'))return;
  event.respondWith(fetch(event.request).catch(()=>caches.match(event.request)));
});
// Diagnostic limité à ce navigateur : horodatage et résultat d'affichage seulement.
function recordPushStatus(status,error,details){
  return new Promise(resolve=>{
    try{
      const open=indexedDB.open('ei-push-debug-v1',1);
      open.onupgradeneeded=()=>{
        if(!open.result.objectStoreNames.contains('events'))open.result.createObjectStore('events');
      };
      open.onerror=()=>resolve();
      open.onblocked=()=>resolve();
      open.onsuccess=()=>{
        const db=open.result;
        const tx=db.transaction('events','readwrite');
        const entry={at:new Date().toISOString(),status,error:error||null,...(details||{})};
        const store=tx.objectStore('events');
        store.put(entry,'last');
        if(status==='received')store.put(entry,'last_received');
        if(status==='shown'||status==='error')store.put(entry,'last_display');
        if(status==='click-opened'||status==='click-failed')store.put(entry,'last_click');
        tx.oncomplete=()=>{db.close();resolve()};
        tx.onerror=()=>{db.close();resolve()};
        tx.onabort=()=>{db.close();resolve()};
      };
    }catch(_){resolve()}
  });
}
// Accusés de réception facultatifs : un serveur indisponible ne doit jamais
// empêcher l'affichage d'une notification.
// Durable outbox: each receipt is independent, including received and shown.
function receiptStore(mode, action){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('ei-push-outbox-v1',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('receipts',{keyPath:'key'});
  req.onerror=()=>reject(req.error); req.onblocked=()=>reject(new Error('blocked'));
  req.onsuccess=()=>{
   const db=req.result; let tx;
   try{tx=db.transaction('receipts',mode); const op=action(tx.objectStore('receipts'));
    tx.oncomplete=()=>{db.close();resolve(op.result)};
    tx.onerror=tx.onabort=()=>{db.close();reject(tx.error)};
   }catch(e){db.close();reject(e)}
  };
 });
}
// Un flush et un nouvel événement peuvent reprendre le même ACK ensemble.
// Partager leur requête évite de saturer le réseau mobile avec des doublons.
const receiptFlights=new Map();
function transmitReceipt(entry){
 if(!receiptFlights.has(entry.key)){
  const task=sendReceipt(entry).finally(()=>receiptFlights.delete(entry.key));
  receiptFlights.set(entry.key,task);
 }
 return receiptFlights.get(entry.key);
}
async function sendReceipt(entry){
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),5000);
 try{
  const response=await fetch('https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/push-receipt',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({id:entry.id,status:entry.status,at:entry.at,error:entry.error,receivedAt:entry.receivedAt,
    workerVersion:entry.workerVersion,originalShownAt:entry.originalShownAt}),
   cache:'no-store',signal:controller.signal
  });
  if(response.ok||response.status===400||response.status===404){
   await optionalWork(()=>receiptStore('readwrite',s=>s.delete(entry.key)),1000);
   return response.ok;
  }
  return false;
 }catch(_){return false;}finally{clearTimeout(timer)}
}
async function reportPushReceipt(id,status,at,error,receivedAt,originalShownAt,version=WORKER_VERSION){
 if(typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))return;
 let entry={key:id+':'+status+(status==='error'&&error?':'+error:''),id,status,at,error:error||null,receivedAt:receivedAt||null,
  workerVersion:version,originalShownAt:originalShownAt||null};
 // Conserver l'heure initiale si cet accusé attend déjà dans la file.
 await optionalWork(async()=>{const previous=await receiptStore('readonly',s=>s.get(entry.key));if(previous)entry=previous;else await receiptStore('readwrite',s=>s.put(entry));},1500);
 const sent=await transmitReceipt(entry);
 if(!sent&&self.registration.sync)await optionalWork(()=>self.registration.sync.register('ei-push-receipts'),500);
}
async function flushReceipts(){
 let entries=[];
 await optionalWork(async()=>{entries=await receiptStore('readonly',s=>s.getAll())},800);
 const cutoff=Date.now()-7*86400000;
 const expired=entries.filter(e=>Date.parse(e.at)<cutoff);
 await optionalWork(()=>Promise.all(expired.map(e=>receiptStore('readwrite',s=>s.delete(e.key)))),800);
 await Promise.allSettled(entries.filter(e=>Date.parse(e.at)>=cutoff).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).slice(0,24).map(transmitReceipt));
 let pending=[];await optionalWork(async()=>{pending=await receiptStore('readonly',s=>s.getAll())},800);
 return pending.some(e=>Date.parse(e.at)>=cutoff);
}
// Une notification encore présente prouve un affichage, même si le premier
// accusé a été interrompu. L'heure est celle du constat, pas une heure inventée.
async function reconcileVisibleReceipts(){
 let notifications=[];
 await optionalWork(async()=>{notifications=await self.registration.getNotifications()},1200);
 const unique=new Map();
 for(const n of notifications){
  const d=n.data;
  if(d?.receiptId && d?.receivedAt && Date.parse(d.receivedAt)>=Date.now()-7*86400000)
   unique.set(d.receiptId,d);
 }
 await Promise.allSettled([...unique.values()].slice(0,24).map(d=>reportPushReceipt(d.receiptId,'shown',new Date().toISOString(),null,d.receivedAt,null,d.workerVersion||'unknown')));
}
let flushTask;
function recoverReceipts(){
 if(!flushTask)flushTask=(async()=>{await reconcileVisibleReceipts();return await flushReceipts()})().finally(()=>{flushTask=null});
 return flushTask;
}
self.addEventListener('message',event=>{
 if(event.data?.type==='ei-push-worker-info'||event.data?.type==='ei-push-flush')
  event.waitUntil(optionalWork(recoverReceipts,15000));
});
self.addEventListener('sync',event=>{
 if(event.tag==='ei-push-receipts')event.waitUntil(flushReceipts().then(pending=>{if(pending)throw new Error('Receipts pending')}));
});
// Réservations atomiques et trace persistante : une reprise serveur ne réaffiche
// jamais une Tribune déjà montrée, même après fermeture de la notification.
function notificationDisplay(id,mark=null,tribune=false){
 return new Promise(resolve=>{
  let settled=false;const finish=value=>{if(!settled){settled=true;clearTimeout(timer);resolve(value);}};
  const timer=setTimeout(()=>finish({state:'unavailable'}),1000);
  try{
   const open=indexedDB.open(tribune?'ei-tribune-displays-v1':'ei-push-displays-v1',1);
   open.onupgradeneeded=()=>open.result.createObjectStore('events');
   open.onerror=open.onblocked=()=>finish({state:'unavailable'});
   open.onsuccess=()=>{
    const db=open.result;
    if(settled){db.close();return;}
    const tx=db.transaction('events','readwrite'),store=tx.objectStore('events');let outcome={state:'display'};
    const read=store.get(id);
    read.onsuccess=()=>{
     const old=read.result;
     if(mark){
      const state=old?.shown?'shown':mark;
      store.put({state,shown:state==='shown',at:old?.shown?old.at:Date.now()},id);
      outcome={state};
     }
     else if(old?.shown&&Date.now()-old.at<7*86400000)outcome={state:'shown',at:old.at};
     // Un timeout n'annule pas showNotification. Conserver la réservation
     // dans ce cas, même si le navigateur redémarre entre les deux événements.
     else if(old&&old.state!=='failed'&&Date.now()-old.at<7*86400000)outcome={state:'busy'};
     else store.put({state:'pending',shown:false,at:Date.now()},id);
    };
    tx.oncomplete=()=>{db.close();finish(outcome);};
    tx.onerror=tx.onabort=()=>{db.close();finish({state:'unavailable'});};
   };
  }catch(_){finish({state:'unavailable'});}
 });
}
function notificationAllowed(){
 const permission=self.Notification?.permission;
 return permission!=='denied'&&permission!=='default';
}
async function showPushNotification(title,options,checkFresh){
 // Le repli est réservé à un rejet explicite. Une promesse encore en attente
 // peut aboutir après le timeout de diagnostic et ne doit pas être rejouée.
 if(!notificationAllowed())throw new Error('permission-disabled');
 try{await self.registration.showNotification(title,{...options,badge:NOTIFICATION_BADGE});}
 catch{
  if(!notificationAllowed())throw new Error('permission-disabled');
  checkFresh();
  try{await self.registration.showNotification(title,options);}
  catch{throw new Error(notificationAllowed()?'display-failed':'permission-disabled');}
 }
}
function tribuneQuiet(){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
 return Number(p.hour)<8||Number(p.hour)>22||(Number(p.hour)===22&&Number(p.minute)>=30);
}
self.addEventListener('push',event=>{
  event.waitUntil((async()=>{
    let payload={};
    try{payload=event.data?event.data.json():{}}catch{payload={}}
    const title=typeof payload.title==='string'?payload.title:'Écurie Initial';
    const body=typeof payload.body==='string'?payload.body:'Une nouvelle information est disponible.';
    let url='/application/';
    try{
      const target=new URL(payload.url||url,self.location.origin);
      if(target.origin===self.location.origin)url=target.href;
    }catch{}
    const receiptId=typeof payload.receipt_id==='string'?payload.receipt_id:null;
    const receivedAt=new Date().toISOString();
    const tribune=typeof payload.tag==='string'&&/^tribune:(publication|commentaire):[0-9a-f-]{36}$/.test(payload.tag);
    const eventId=typeof payload.tag==='string'&&payload.tag.length<=300&&!payload.tag.startsWith('admin-test:')?payload.tag:null;
    const options={body,icon:'/application/icon-ei-original-192.png?v=20261201logo',tag:typeof payload.tag==='string'?payload.tag:undefined,
      data:{url,receiptId,receivedAt,workerVersion:WORKER_VERSION},renotify:false};
    function checkFresh(){
      if(eventId&&tribuneQuiet())throw new Error('quiet-hours');
      if(payload.expires_at&&Date.parse(payload.expires_at)<=Date.now())throw new Error('expired');
      if(eventId?.startsWith('results:')){
        const date=payload.result_date||eventId.split('|')[1];
        if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))throw new Error('expired');
        const departure=Date.parse(payload.race_departure||'');
        const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
        if(Number.isFinite(departure)?Date.now()>=departure+12*3600000:date!==today)throw new Error('expired');
      }
    }
    let shownReport;
    function confirmShown(){
      if(shownReport)return shownReport;
      const at=new Date().toISOString();
      shownReport=Promise.allSettled([
        eventId?notificationDisplay(eventId,'shown',tribune):null,
        reportPushReceipt(receiptId,'shown',at,null,receivedAt),
        optionalWork(()=>recordPushStatus('shown',null,{at,version:WORKER_VERSION}))
      ]);
      return shownReport;
    }
    const displayTask=(async()=>{
      checkFresh();
      const reservation=eventId?await notificationDisplay(eventId,null,tribune):{state:'unavailable'};
      if(reservation.state==='shown')return {status:'duplicate',originalShownAt:new Date(reservation.at).toISOString()};
      if(reservation.state==='busy')throw new Error('display-busy');
      if(reservation.state==='unavailable'&&payload.retry)throw new Error('dedupe-unavailable');
      try{
        checkFresh();
        await showPushNotification(title,options,checkFresh);
      }catch(error){
        // Seule une réservation que le stockage a pu libérer autorise une reprise.
        if(reservation.state==='display'){
          const release=await notificationDisplay(eventId,'failed',tribune);
          if(error.message==='display-failed'&&release.state!=='failed')throw new Error('dedupe-unavailable');
        }else if(eventId&&error.message==='display-failed')throw new Error('dedupe-unavailable');
        throw error;
      }
      event.waitUntil(optionalWork(confirmShown,10000));
      return {status:'shown'};
    })();
    // Garder en vie l'appel système pour enregistrer son éventuel succès tardif.
    event.waitUntil(displayTask.catch(()=>{}));
    const receivedReport=reportPushReceipt(receiptId,'received',receivedAt);
    const localReceived=optionalWork(()=>recordPushStatus('received',null,{at:receivedAt,version:WORKER_VERSION}));
    let outcome;
    let displayTimer;
    try{
      outcome=await Promise.race([displayTask,new Promise(resolve=>{displayTimer=setTimeout(()=>resolve({status:'error',error:'display-timeout'}),12000)})]);
    }catch(error){
      outcome={status:'error',error:error?.message||'erreur d’affichage'};
    }finally{clearTimeout(displayTimer)}
    if(outcome.error==='display-timeout'&&receiptId){
      await optionalWork(async()=>{
        const visible=await self.registration.getNotifications({tag:options.tag});
        if(visible.some(n=>n.data?.receiptId===receiptId))event.waitUntil(optionalWork(confirmShown,10000));
      },1200);
      if(shownReport)outcome={status:'shown'};
      else event.waitUntil(displayTask.catch(error=>{
        if(error?.message==='display-failed')return reportPushReceipt(receiptId,'error',new Date().toISOString(),error.message,receivedAt);
      }));
    }
    const displayAt=new Date().toISOString();
    const report=outcome.status==='shown'?shownReport:Promise.allSettled([
      optionalWork(()=>recordPushStatus(outcome.status,outcome.error,{at:displayAt,version:WORKER_VERSION})),
      reportPushReceipt(receiptId,outcome.status,displayAt,outcome.error,receivedAt,outcome.originalShownAt)
    ]);
    await optionalWork(()=>Promise.allSettled([localReceived,receivedReport,report,flushReceipts()]),12000);
  })());
});
self.addEventListener('notificationclick',event=>{
  const d=event.notification.data;
  if(d?.receiptId)event.waitUntil(optionalWork(()=>reportPushReceipt(d.receiptId,'shown',new Date().toISOString(),null,d.receivedAt,null,d.workerVersion||'unknown'),8000));
  event.notification.close();
  event.waitUntil((async()=>{
    // Conserver le chemin, le ?info=... et l'ancre #nouvelles-privees.
    // Refuser les domaines extérieurs, pour qu'une notification ne puisse
    // jamais rediriger vers un site arbitraire.
    const fallback=new URL('/application/',self.location.origin);
    let target=fallback;
    try{
      const candidate=new URL(event.notification.data?.url||fallback.href,self.location.origin);
      if(candidate.origin===self.location.origin&&/^https?:$/.test(candidate.protocol))target=candidate;
    }catch(_){}
    const route=target.pathname+target.search+target.hash;
    let lastError='Aucune fenêtre disponible';
    let windows=[];
    try{windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});}
    catch(error){lastError=String(error?.message||error);}
    const sameOrigin=windows.filter(client=>{
      try{return new URL(client.url).origin===self.location.origin}catch(_){return false}
    });
    // Préférer une fenêtre de l'application, pas un onglet quelconque du site.
    const candidates=[
      ...sameOrigin.filter(client=>client.url.startsWith(self.location.origin+'/application/')),
      ...sameOrigin.filter(client=>!client.url.startsWith(self.location.origin+'/application/'))
    ];
    for(const client of candidates){
      try{
        if(client.url===target.href){
          await client.focus();
          await recordPushStatus('click-opened',null,{route,method:'focus'});
          return;
        }
        if(typeof client.navigate==='function'){
          const navigated=await client.navigate(target.href);
          if(navigated){
            await navigated.focus();
            await recordPushStatus('click-opened',null,{route,method:'navigate'});
            return;
          }
          lastError='Navigation refusée par le navigateur';
        }
      }catch(error){lastError=String(error?.message||error)}
    }
    // Repli indispensable sur iOS et si navigate() échoue dans une PWA.
    try{
      const opened=await self.clients.openWindow(target.href);
      if(opened){
        await opened.focus();
        await recordPushStatus('click-opened',null,{route,method:'openWindow'});
        return;
      }
      lastError='Ouverture refusée par le téléphone';
    }catch(error){lastError=String(error?.message||error)}
    await recordPushStatus('click-failed',lastError,{route,method:'none'});
  })());
});
