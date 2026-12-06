// Fenêtre des réactions : seuls les noms autorisés, jamais les identifiants.
export async function showLikePeople(trigger,loadNames){
 const dialog=document.createElement('dialog');
 dialog.setAttribute('aria-label','Personnes qui aiment cette publication');
 Object.assign(dialog.style,{width:'min(90vw,360px)',maxHeight:'75vh',overflow:'auto',border:'1px solid #e4d8cc',borderRadius:'14px',padding:'18px',background:'#fff',color:'#25211e',boxSizing:'border-box',boxShadow:'0 8px 32px #0004'});
 const heading=document.createElement('h2');heading.textContent='👍 Personnes qui aiment';heading.style.fontSize='18px';heading.style.margin='0 0 12px';
 const content=document.createElement('div');content.setAttribute('role','status');content.textContent='Chargement…';
 const close=document.createElement('button');close.type='button';close.textContent='Fermer';Object.assign(close.style,{marginTop:'16px',padding:'10px 16px',background:'#f47721',color:'#171717',border:'0',borderRadius:'9px',fontWeight:'700',cursor:'pointer'});
 dialog.append(heading,content,close);document.body.append(dialog);
 close.onclick=()=>dialog.close();
 dialog.addEventListener('close',()=>{dialog.remove();if(trigger.isConnected)trigger.focus();},{once:true});
 try{dialog.showModal();close.focus();}catch(e){dialog.remove();return;}
 try{
  const names=await loadNames();if(!dialog.isConnected)return;
  content.replaceChildren();
  if(!names.length){content.textContent='Aucun J’aime pour le moment.';return;}
  const list=document.createElement('ul');Object.assign(list.style,{paddingLeft:'20px',margin:'0',lineHeight:'1.8'});
  for(const name of names){const li=document.createElement('li');li.textContent=name||'Membre';list.append(li);}
  content.append(list);
 }catch(e){if(dialog.isConnected)content.textContent=e?.message==='login-required'?'Connectez-vous avec un compte membre actif pour consulter les noms.':'Liste momentanément indisponible. Réessayez.';}
}
