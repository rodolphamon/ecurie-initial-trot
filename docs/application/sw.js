// Service Worker de l'application Écurie Initial.
// Cache minimal ; aucun contenu privé conservé volontairement en cache.
const CACHE='ei-app-shell-v27';
const WORKER_VERSION='20261211-push-v27';
// Chrome charge les ressources d'une notification avant de la publier.
// Incorporer le badge pour que l'affichage ne dépende pas de ce téléchargement.
const NOTIFICATION_BADGE='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgBAMAAAAQtmoLAAAAMFBMVEXuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhLuZhIRyEXJAAAAEHRSTlMAESIzRFVmd4iZqrvM3e7/dpUBFQAAA0NJREFUeNrtl01oE0EUx/+7m7T1o5CCFARb09SeLG1pEQSLRurFk0U8ig16EQQV6knRVjyJgr3oSU3xIOKlvXqQVooBQaxFEKmSaBEsLc0G+5GkTfI8zG6yu/Oy2fVY+i6z++a9mX0z83tvFtiRbS3qqE+Hhs+mp0eH5iafMzxa9Wev6Os+Q6Ccvxiay4aB2sYRALehRXQoaU+jD5GQtP7H2+cEdMOjGPUY8XHDwfNmqykiIprxvqgHiIgWfSxrGgC++XA4AgBtPvZ5gojor3d7jSgxRT4O0276inrKenfoXgwB/XnvDq/DAJSn3h16RCT/mQ0U23Jckg02x+tiAIClSbmzhWSZNI83d/SuMQ49mCUiolKIcZiV7TcRFA85xj7ITLCKveLhF5ME6plBnmFAPMSZzjPMDGG3EKZk+zwCjhAsaUYTjJdmxStlAGTN71xiDyUREU3btSeEdoxxMLoGGXiIwtW4oqIjY5ixMMlEdG3YtbuEtsKn6tyFebtDh2ieMzN0ibFidm3cPFFMjeE2SNGNEyXzoKSFadJinu1sEOivNXI1RpY5tJpQyNLKOMQwUj2EEdm+CEXk7S2O7ZTssIE68bBm3S4THmbv5829+cjM0MiEMGjyH3WpfBYpmJAXbBXPaK+L5tzPSlcJAbE6+er8b9q1exhCVNvJc4x1SjRj1fmf5CAvE9Ik8x91Vh4rIepdqavAQj5nvHaGpS5HGesWWmMBtd8y/9McPCYhQzGZKzttqoDHKIYNOQtA6ooMD2YuC9OFgwCgvn03KqUGBwxd1kJyIVcLnoJBiAhhv70AMfDQusF/DgCCqSyTGhy1rV60CwC0qZItgdZxIURbyllYjdOXmvBsmRUyDC1O+VDN4rkq4CklEJygkiOjV/hPl2U8SFT68eokjqaIXjhuAn2A7jzvSaWX9BS0+8PA+36v94qOBzoRJarfNSrakBJp7xvoBYDEMTcHpb2vN9LWpIQUY13o5XmXTzh085NjsZYvupjve+jc8cLjsIv9aUd2XXlzI+xywVJu3QOQTunpDGVAejKZzLhezO4QfX8y4P1X6ip9OOvn5ne4OOzrphhcjvqyxxUf9ioALTi983e+7eUfqECeGB07MM8AAAAASUVORK5CYII=';
// Les vignettes de podium sont intégrées pour éviter un téléchargement à l'affichage.
const TRANSPARENT_ICON='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAYAAABS3GwHAAAApklEQVR42u3BMQEAAADCoPVPbQlPoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPgZA3gABFrSBrAAAAABJRU5ErkJggg==';
const PODIUM_ICONS={
  1:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAMAAAD04JH5AAAB71BMVEXUZBDISwvlrxa2FwHuwCjkqg7XlALZlAbXFgzMRgjhpQzhpQvmrArnsgvuswvjqw/nsBLMFgnhpgvtvAv1zBT3zhv72Rv1xRTQjALqrRL93CD92h381x32xhnNUAj81BztvRLGaBn8zRrjrBPnpgjgowLmpALnqwLfnAHHQQjttBP7xxjurQn7xBb3vBH1txH6wBPelgHZlwHztAzcmQX52kf0zjP1yij21EXZlwP1uQ7762398n3752z87XT2yjb873v99IT41jjvxif1vRv1zjz32lT3uAn88IT65WT21Uz76XL55FzlngHyrwf99or43lvrqwT65mbwxjbrpgT532P0zkPttBvuvCLzvSTilwHVkgLXiQrtuybLFgr+8nbruhjoswLQFQrqtAPuxRnpugfrvATvxBP52Ce9KQPtwgfHSAW2AQC1DADWdgrvxAq8KgC8BAC4CwLIOQXoeRvKJgn74jPmgQ7OFQrPUQrdZhO+CQLCEAa9EwPqhRrDEQXzxg3OFArFCwS+NAHZRRPDDwfbNxHpah3eWxfLBwbylCjMEAbJFwnLDQbuiSPOEgjqeCHXKw3WCwnmWBrSFQvlSRbWFQv0lynVGQzuciLyiyfXCQnaFgzbGA3dKRHcFgzYFw3XGA3iNhTyex/NFAm5M1v/AAAApXRSTlMACzhBWWeaiVIi0Oj9/f3YvSv6/fz8+fyj/Pz8/P0R/PwJ/PH8/fz8/Bn8/Pz8/P39/Ob8+f39/f3G/P39/f39/f39/f39/f39/f39/fz9/f38/f38/f39/f395f39R/38/Fn9/fz9/f3J/P38+/n9/PyV/f39/f1n/f39zfv9/v2l/P396fz8/fv7/f38/Pz9/fv9zf38/P39/fz9/fz2m+j+/bT39lckAAAPdklEQVR42u1agVsS2fq2cNVtZ6Y1RLRdFb3DMCmCCItoSBDBJjIlSuKdq9dIUSvMsLzXloyVaxqK4moRNyHr7u8P/X3nDCCo7XYH8nnu8/Q+CiPMnPc93/d+3zkDVlR8xVd8xVf8z+LceUnlN1WA6sqa8+fOmPzbyqoL3xEESVIkgCCIi99X1ZyZiNqqi5dISlpXJ6sXUFdXJ5eSxMWGyjPQcK7yQiMpldfV11++/MMPP+ZRL2uSg4aqb78sfXP1RUIql12+/GNLnhqOs6hvUhCXqs5/OfrWyu8IaV09Im+B3x8uZ/FjXkKLTE4QDbVfKvcXCbKuvqUeeH4EVplcIcUGhIzIBfq2traWJjnxl2++CH81QcrrMQ8iJ2mlUsmoUA3QjJJV0qS85XJLm0zW1tZEEheulH/6FwgFTBHNvkVOKpUqsALywQ8o/rImBbxEtzdBCNo6OtrkarqyzPySi4QcR7hFplAqCYG8pQhNlJIl5EhAR0cTSVeVl/8vJJ5dS5tUqaTqWk4gq41WwnkdnZ2dHe3092VsCpUE2QTzamuTM0pKhunaTipA0DBMewdWoKUvNpePn2iSg4I2Skk0tRXgOD2KPqVkNEhBp5a5UKYYSGiiU94p7+ikldq2P0CHADnNaoG/q6tcCiSXCLkcRtQoaTnKA0rFp8gxOgkd0akBtDPfl4H/Sjeh0cg1nVolgQKbJRHKDRMXCugUQOnoLkFBdekCGhgtDCXXs5i/s+PT6MxB06XX0XCRVkMwJfeDaobQggI9SwuDyzs7Ov+QX9OFwq830BotgFaWuDadv0Rr9TAQCzNCRuj4ydj5R9D0mJpQ8DWUjgAFepLpLTUBpF7f16dk+2DQzi7jVXNP16fpuwD9FqMWTZ7QUVq9Xl9iEipZGgbR0gZKq+m7Zuyx2q73IZau06iR77r6esy2a3ajXqtnWBBAUXR3Cf3oXDdNUTCKge7Tam5YHCarA8dX05UHZu/E5AL6rlmc1yw3QIGOwQJKqYRvlFgAy0IUfr5ucxqbNMfQpekqIMfQgw9umvRaitERekqtZgyiNyit3TShpvS0gYA8/PyTtX/A6upDNXE6tBg/OwbdA1YnXKHmdMCvphnRC2MNS8MAlIGFMNhvOW6bbUMaPWbJkiExuWfhoK9PrzdZbbddt5r0eo+OoTwemukW25F7GZogKNoAebgxrLWbHHaYl75Pq9eeBKq5LG7dcJh6tP03KAiB2uPxMJzIQjjPMnC52sB6KM812wjyVREK/0QaCv70aK/ZHLfUjA5G8NJie0E1y9C0BwLgUXtctjtOi0v/ebhlsjgHbC4PQet0Hq/XK9KGrReAn/awBo9a7XXYrLcHUEV8BsB5zts226gX0q9jkACuWmQGGJBg4Dxen7rdOmiiQAkyJaru04jVR/A4+s1wEcPoWC+MwvWK64JIAGtgaMbl8IzpPfnhKQr9AmFuwmp0SB3Rg/G8f/U4XAzD6xgkwCBmm96ABDAGEOC90z+mHb3mUR8HVnLiVcRvN/n+2n8HqLEAA1sjwgJ/4/C1kEXPkHVo0OzzelBRCBzq0+HB8Hq87WbL0M1hyL6OQwFgRZigdlwQwEMKRm02m53xeD2eHENeSk6M8Dd+00vTXmbCdvM2pABMwHAgoEFEG9QZ4HoWBHi9VP/gBLJzHjklR7POqkNv0jScy4wNDhI5AbwYF36jM0AIWB3PENe8PtqrLhKAReAHtccr0ObfRIGDsNE+ZoRgeEGAiG5cxQoCGIYYdDRODPvQtIrC4C3kZY4JaBweaxyxqgUBLCdiU9CQF8AMWFw3h5nsyKeIEEgFefgM5J47Vqeln+aQAF7Hi+iFvSzPcSCAY7hRm8U2weT4swfH+Y9jwmq1uXgOUsjzvM7wrSgB4CEkgBi0jXLMaRCoT+NHsvsJHtIPAnQ69r/fHPeCeBQBniM43wjvo5nPBMdhsT5+xMc1cjzqhjANiYgIADfH6nT8hLOxcXS4gODTzAUYGKUb74zwPIqiKAHIhEgAx/lsbtNNJ1dIwuCf7PHpAlzmUafNxwkCeO68SAEMmIhzmgfNE9wpJAVgCp9R6U+YrbYhDtYCDgkQUQVVuryAxn6biyuY5qdlFIB33R5uBAE0EiCmEVVnBUAZ8PQoPTHBHzng03HImpDjx3zsKA0lqFNhD3a3/tcC/i4IQI1gxEc39o/yuMFwn05EYYx4x3AjDcXD8x7UhsSsBRJkHR4J4EbMoy7zCFdQAqdOvPAN3ciky2UDARzsC2FZE3Fr0NyNGwEDApghsyXnwj+rRSEADO+zWmx30H6E1kEfFHWH2sviZgwJ5BqHbENM++cLgNJlnLahRuiBKtQIeRFtQFgOoY/o8J5mzOcb+PxOyDHDPt8YsgJHwRg6cfdGEuRCllGCAGKEaHeZ25nP7saNFldj4wjB8TSp43mDV9Td4ZVuoa3DngZM4Lxqufv5AmAXj7LG8BRYgOe9NWIEVDSgouNUaEtAu23mQard+wekqoLjdrrfdnuAho1IO9qOeER+RlHDCsMhExCOYRczMIaZclToQIXACM95EWAXl8VEwpUECT42eETen5/7m8CDd0UwrTGLM0vEZCmLkddmst4lhZO0OIu0RJwAdHeKqVAIxlwOp2VY9adAFwxZnKPOCUggSaGWoBb9QVlzNxZAMiCEcE1aJgdIE/lnCgiTZwgWQieBA4DgqRErAIdAxaj8LExE1TPU7ySHTX8WAVO/39U/ZEehoCjEr75Qwrd03dhZfkInpJy0Dwy2H5H5BRQJUFiG7aSQC1Ij3CGID0BFxT0WO5uCJAC9acg9aLbbjYg5x+4XjrP0RrvdOugeMk0hAXICB6ChohT0CqVGQUdQqezDFovZPjZpVxXxH4XBbrYbbeZJ9xji11CoKkhDad+l1hqEYFMsioF/2q5QjFiuSo121ZRAPDWVPVDZ7eRwv/GuwmgHNQyr1aALaXWpH9hXK3H6SUoplP5dk/vqpN1uM/qnMDuiR0eqEbN9enLQbbJjNUy7HCuneltLFNDaK2RXKkUC/H7HVcvggN3eb1EYHYGpgMA/ZTIqzBa7cWDQbHGgdDBaGU6K9LvSv8xuvjCFTSaVIhv4VYHpab/UNGz5aXpyQOGfmZqZ8QfckwqTZdgknbo7De4Afo0MO5MkaipKR61BSLJUjroiOrJbzGYQ4LS5je4BNzzcdk6bBi2WfjuOh0olbxJcqi7DNzZoUcorIDkGH9iNxtnA9auTP123ut1XjdctV6/7FUbjNInLgZQ14fNJqlzfnkoMONH+gFybjQEKg9vdIx8yzswY3fIet3s6X46zc7M4EAFp+b69rWGx5f1+eROJJUwFAjMzM1Oz08gCs7NTM9liVKkCsrmAoJYq57fHNYYZ4AQSqUzWjiRA/c0UIhDA9NK5OTmSGpialZb32+v74w8CASxBIZMpCCEMQhzQ65jePzs3Jwv48Ut15MOy/h+FJDj/KCAFOpAwJZXN9ShIFaNSFawGAWCfq8P0MzML04bHocVyClgMBZ+MX1qQBgQNgVkZ0PVMzyoCZEAx29QDf83JFqYE+hl5+6NHweB8c/n4r8yHgk+X5h+RCyi84D6/P7AgQ7TX//EPRD43KwXrCfR10+OPg/9cCoaWyyfgXii4BHOCKAQWUCIQcOgDOQPkzCiVT196CGc++yUYfl42/tbn4eAvD4PhkCBhQZo1vvCEHx/gh4W6WcPD+WAwFFx5EQmFJWUrwnAw8iIMwwJCjx9dmq37FUQECqrwwYMHC7/W1d0dF+iDIPhZMLxaLgGrYRzSUAhLCK48fMS2g4hfF3IA7rpZYvzZYywxhH6WnobC82WqxNpwOPpiKYQECAAN/3r2aPwSQSoUitnZWSlhGH/2rxWBHSMcDj19EoyWqRIXo8E1mA8gVKAB6mzl8eNn40+ePH6MufPsiD8cgkuiz8vyLxzNLyOhp+uhaFjAkQCEMHjjGDuWGo1C0KKRslTiciS09CIqoCAMAisyG855TkI4Sx8N/bIRitwvh4DnkdDGq1jkSEG4MAZLTzFzMEsePcLS5lY0UgYbSiLR+It4dDs3bhiryCoIrwTBbLnYR4sQe7EW3SqDDVfj0Vcbsa2tre28hmg+CmtL4M+Ts98GbMXWdqKJlyX/W11tZCuys76d2EKIHJewGwmGd+JQocfpQcDW1uZv0cS9kmswEV3b2UskEltYw1EYQELwyS70vFevgifo0amJ2P5uLFHqgtD6OhHbebOXBCSQCpBwpCC4uwYClnbCx7mBPZFIJn57m4okStyYSxKR394mszgmIQTUkHyQETrKfI4dIba7H0uVuCCspmL//vdeqkACsoKQiNAvEPz5+eDabhF/jj6Z2lvfTKbiJVVibTyZeruezAvAQUjkrLADC8Tiy/DKzhLmL2LHCpLv1rZTJVXiYiq2v3mQSqfTyQIIaQZzok3H6kpwYyMWyQa/8DQIwf7OXqqUBeHcy9Te5puDTLpYgZCI6M56MLJYUbMyDz0P+BPH+eGSzNv3iVQJC8Jyamv9bTqLZLGE2G+b0chKLW7VT9diiaLgJ9Hp6XTmYHcjlrpfigX3djcOMplMOoP4DwsVxHZfheLI4ouR4PpOrIj+MCloziTXoYRSom1YmwILvk9nkILk4WEmUxiD1OZSNI52fbUrEcjGduHsgfoQ1KbSmb13b/bE2/ADuGgXBeDwEI95/3UaZxbX+P5uNC4EdzUSgtUiz595XfPhNahNpw8PYYB3e6mPIm3Y/DGTfPufZCqFIvBxdbm2oubICHvv1qNxwV6SeCS+k8plPplBva8WiUChSG2+P8yIXBDuZbagkwA7Ihc+6llNCz5I762/246/zN773I9HN/ahW2GrpvOt70rNh+eHBxsbexmRC8LzzMHv+3uvFyVHEazN8mcOdvZj8RzVcjwCSnHyk+nDIsvVLn94BFYQdYcgSaU/Niwfc/AiCgHwvH+biqck+XaR2N55c4ALJX3Cca21y6uibHjvg+TcKatjGre4jd3C+l6Mx978foCKJH264Ur9rK7wLknw4eb6VqqmeMl4DwVymL5X8aVxPw3F9QaK6+W5okVzY+MAbPi69YsLkKQhA2DBovZSg3t28jBTU/HlsZreAwsmi9f556nt39/sZf7vDPgrrnxEtX1sp7Oc2gYbpmrPQkDFvfTO++SxYDd/TCV33q+eCX9F6/3fY6nXJ9aN2P7G2QQALLe+nbp3om1tv6+uOCuspj82n9w7PG89MwHNyZPZXk5KKs4Oyyez3bxY8RVf8b+J/wdlrpVIJuDWPgAAAABJRU5ErkJggg==',
  2:'data:image/png;base64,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',
  3:'data:image/png;base64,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'
};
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
 // push-dispatch inscrit le classement dans l'identifiant du résultat.
 const rank=options.tag?.startsWith('results:')?options.tag.match(/\|rank:([123])$/)?.[1]:undefined;
 const icon=PODIUM_ICONS[rank]||TRANSPARENT_ICON;
 try{await self.registration.showNotification(title,{...options,badge:NOTIFICATION_BADGE,icon});}
 catch{
  if(!notificationAllowed())throw new Error('permission-disabled');
  checkFresh();
  try{await self.registration.showNotification(title,{...options,icon});}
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
    const options={body,tag:typeof payload.tag==='string'?payload.tag:undefined,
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
