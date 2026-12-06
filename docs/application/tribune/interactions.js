import {showLikePeople} from '../like-people.js?v=20261206likes2';
// Même table et mêmes droits que les réactions aux actualités privées.
export async function loadLikes(db,column,ids){
 const rows=[];
 if(!ids.length)return rows;
 for(let start=0;;start+=500){
  const {data,error}=await db.from('ei_private_news_reactions').select('id,auteur_id,auteur_nom,'+column)
   .in(column,ids).eq('type','heart').order('id').range(start,start+499);
  if(error)throw error;rows.push(...data);if(data.length<500)return rows;
 }
}
export function attachLike(host,db,{column,id,userId,readOnly,rows=[]}){
 const wrap=document.createElement('span');wrap.className='tribune-like';
 const button=document.createElement('button');button.type='button';button.className='tribune-action';
 const counter=document.createElement('button');counter.type='button';counter.className='tribune-action';counter.setAttribute('aria-label','Voir les personnes qui aiment');
 const status=document.createElement('small');status.setAttribute('role','status');
 let likes=rows.filter(r=>r[column]===id),busy=false;
 const draw=()=>{button.textContent='👍 J’aime';counter.textContent='('+likes.length+')';button.setAttribute('aria-pressed',String(likes.some(r=>r.auteur_id===userId)));button.disabled=!!readOnly||busy;};
 counter.onclick=()=>showLikePeople(counter,async()=>{
  const latest=await loadLikes(db,column,[id]);return latest.map(r=>r.auteur_nom).sort((a,b)=>(a||'').localeCompare(b||'','fr'));
 });
 button.onclick=async()=>{
  if(busy||readOnly)return;busy=true;draw();status.textContent='';
  try{
   const mine=likes.find(r=>r.auteur_id===userId);
   const {error}=await (mine?db.from('ei_private_news_reactions').delete().eq('id',mine.id).eq('auteur_id',userId):
    db.from('ei_private_news_reactions').insert({[column]:id,type:'heart'}));
   if(error&&error.code!=='23505')throw error;
   likes=await loadLikes(db,column,[id]);
  }catch(_){status.textContent='Actualisation impossible. Réessayez.';}
  finally{busy=false;draw();}
 };
 draw();wrap.append(button,counter,status);host.append(wrap);return button;
}
