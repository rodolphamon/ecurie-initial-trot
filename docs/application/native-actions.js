const nativeRequests=new Map();
let boundBridge;
// Progressive enhancement: browsers keep their clipboard API; the APK uses its
// first-party, main-frame-only message bridge when WebView lacks that API.
export async function copyText(value) {
  const text=String(value);
  if(navigator.clipboard?.writeText){
    try { await navigator.clipboard.writeText(text); return; } catch {}
  }
  const bridge=window.EINativeActions;
  if(bridge){
    if(boundBridge!==bridge){
      const previous=bridge.onmessage;boundBridge=bridge;
      bridge.onmessage=event=>{
        let response;try{response=JSON.parse(event.data)}catch{return;}
        const request=nativeRequests.get(response.id);
        if(!request){previous?.call(bridge,event);return;}
        nativeRequests.delete(response.id);clearTimeout(request.timer);
        response.ok?request.resolve():request.reject(Error('Copie indisponible.'));
      };
    }
    await new Promise((resolve,reject)=>{
      const id=crypto.randomUUID();
      const timer=setTimeout(()=>{nativeRequests.delete(id);reject(Error('Copie indisponible.'));},3000);
      nativeRequests.set(id,{resolve,reject,timer});
      try{bridge.postMessage(JSON.stringify({id,action:'copy',text}));}
      catch(error){clearTimeout(timer);nativeRequests.delete(id);reject(error);}
    });
    return;
  }
  const input=document.createElement('textarea');input.value=text;
  input.style.cssText='position:fixed;left:0;top:0;opacity:0';
  input.setAttribute('readonly','');document.body.append(input);
  const focused=document.activeElement;input.select();input.setSelectionRange(0,text.length);
  let copied=false;try{copied=document.execCommand('copy');}finally{input.remove();focused?.focus?.({preventScroll:true});}
  if(!copied)throw Error('Copie indisponible.');
}
