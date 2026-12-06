import {showLikePeople} from '../like-people.js?v=20261206likes2';
const commentFields='id,annonce_id,nom_affiche,contenu,created_at';
const node=(tag,text,className)=>{
 const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;return el;
};
const date=s=>new Date(s).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'});

export async function interactionAccount(db){
 try{
  const {data:{user},error}=await db.auth.getUser();
  if(error||!user)return {user:null,canWrite:false,admin:false};
  const {data:account,error:accessError}=await db.from('associes').select('actif,type_compte,administrateur').eq('user_id',user.id).maybeSingle();
  return {user,canWrite:!accessError&&!!account?.actif&&['associe','exterieur'].includes(account.type_compte),admin:!accessError&&!!account?.actif&&!!account?.administrateur};
 }catch{return {user:null,canWrite:false,admin:false};}
}

export function attachPublicNewsInteractions(host,db,news,accountPromise){
 const root=node('section',null,'news-interactions');root.setAttribute('aria-label','Réactions à cette annonce');
 const actions=node('div',null,'news-actions');
 const like=node('button','👍 J’aime','news-action');like.type='button';like.disabled=true;like.setAttribute('aria-pressed','false');
 const likeTotal=node('button','(…)','news-action');likeTotal.type='button';likeTotal.disabled=true;likeTotal.setAttribute('aria-label','Voir les personnes qui aiment cette annonce');
 const toggle=node('button','💬 Commentaires (…)','news-action');toggle.type='button';toggle.setAttribute('aria-expanded','false');
 const discussion=node('div',null,'news-discussion');discussion.id='discussion-'+news.id;discussion.hidden=true;toggle.setAttribute('aria-controls',discussion.id);
 const status=node('p','Chargement des réactions…','news-feedback');status.setAttribute('role','status');
 const older=node('button','Voir les commentaires précédents','news-action');older.type='button';older.hidden=true;
 const list=node('div',null,'news-comments');
 const form=node('form',null,'news-comment-form');form.hidden=true;
 const label=node('label','Votre commentaire');label.htmlFor='comment-text-'+news.id;
 const field=node('textarea');field.id=label.htmlFor;field.name='commentaire';field.required=true;field.maxLength=2000;field.rows=3;field.placeholder='Partagez votre réaction…';
 const submit=node('button','Publier mon commentaire');submit.type='submit';
 const formStatus=node('p','','news-feedback');formStatus.setAttribute('role','status');
 const privacy=node('p','Les commentaires sont publics. Les réponses préviennent l’Écurie et les personnes ayant déjà commenté cette annonce, si leurs notifications sont activées.','muted');
 const access=node('p',null,'news-access');
 form.append(label,field,submit,formStatus,privacy);
 discussion.append(older,list,form,access);
 actions.append(like,likeTotal,toggle);root.append(actions,status,discussion);host.append(root);
 const target=new URLSearchParams(location.search).get('commentaire');
 const focus=Number(new URLSearchParams(location.search).get('id'))===news.id;
 const fields=()=>commentFields+(account?.user?',auteur_id':'');
 let account,liked=false,likeCount=0,likeBusy=false,loaded=false,loading=false,offset=0;
 const comments=new Map();const pageSize=20;
 const drawLike=()=>{likeTotal.textContent='('+likeCount+')';likeTotal.disabled=false;like.setAttribute('aria-pressed',String(liked));like.disabled=likeBusy||!!account?.user&&!account.canWrite;};
 function signIn(){location.href='../connexion/?retour='+encodeURIComponent('/application/actualites/?id='+news.id+'&discussion=1');}
 function renderComments(){
  list.replaceChildren();
  if(!comments.size)list.append(node('p','Soyez le premier à commenter.','muted'));
  for(const c of [...comments.values()].sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id))){
   const row=node('article',null,'news-comment');row.id='commentaire-'+c.id;
   if(c.id===target&&focus)row.classList.add('is-target');
   const header=node('div',null,'news-comment-meta');header.append(node('strong',c.nom_affiche),node('small',date(c.created_at)));
   row.append(header,node('p',c.contenu));
   if(account?.admin||(account?.canWrite&&c.auteur_id===account.user.id)){
    const remove=node('button','Supprimer','news-delete');remove.type='button';
    remove.onclick=async()=>{
     if(!confirm('Supprimer ce commentaire ?'))return;
     remove.disabled=true;formStatus.textContent='';
     try{
      const {data,error}=await db.from('ei_public_news_comments').delete().eq('id',c.id).eq('annonce_id',news.id).select('id');
      if(error||!data?.length)throw error||Error('not-deleted');
      comments.delete(c.id);offset=Math.max(0,offset-1);renderComments();
      await refreshCount();formStatus.textContent='Commentaire supprimé.';
     }catch{formStatus.textContent='Suppression impossible. Réessayez.';remove.disabled=false;}
    };
    row.append(remove);
   }
   list.append(row);
  }
 }
 async function refreshCount(){
  const {count,error}=await db.from('ei_public_news_comments').select('id',{count:'exact',head:true}).eq('annonce_id',news.id);
  if(error)throw error;
  toggle.textContent='💬 Commentaires ('+(count||0)+')';
 }
 async function refreshLikes(){
  const [total,mine]=await Promise.all([
   db.from('ei_public_news_likes').select('annonce_id',{count:'exact',head:true}).eq('annonce_id',news.id),
   account?.user?db.from('ei_public_news_likes').select('annonce_id').eq('annonce_id',news.id).eq('auteur_id',account.user.id):Promise.resolve({data:[],error:null})
  ]);
  if(total.error||mine.error)throw total.error||mine.error;
  likeCount=total.count||0;liked=!!mine.data?.length;drawLike();
 }
 async function loadComments(reset=false){
  if(loading)return;loading=true;older.disabled=true;status.textContent='Chargement des commentaires…';
  try{
   if(reset){offset=0;comments.clear();}
   const {data,error}=await db.from('ei_public_news_comments').select(fields()).eq('annonce_id',news.id)
    .order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+pageSize-1);
   if(error)throw error;
   for(const c of data||[])comments.set(c.id,c);
   offset+=(data||[]).length;older.hidden=(data||[]).length<pageSize;loaded=true;
   if(target&&focus&&!comments.has(target)&&/^[0-9a-f-]{36}$/i.test(target)){
    const {data:specific,error:specificError}=await db.from('ei_public_news_comments').select(fields()).eq('annonce_id',news.id).eq('id',target).maybeSingle();
    if(!specificError&&specific)comments.set(specific.id,specific);
   }
   renderComments();status.textContent='';
   if(target&&focus)document.getElementById('commentaire-'+target)?.scrollIntoView({behavior:'smooth',block:'center'});
  }catch{status.textContent='Commentaires indisponibles. Fermez puis rouvrez la discussion pour réessayer.';}
  finally{loading=false;older.disabled=false;}
 }
 toggle.onclick=async()=>{
  discussion.hidden=!discussion.hidden;toggle.setAttribute('aria-expanded',String(!discussion.hidden));
  if(!discussion.hidden&&!loaded){await ready;await loadComments();}
 };
 older.onclick=()=>loadComments();
 likeTotal.onclick=()=>showLikePeople(likeTotal,async()=>{
  if(!account?.user||(!account.canWrite&&!account.admin))throw Error('login-required');
  const names=[];
  for(let start=0;;start+=500){
   const {data,error}=await db.rpc('ei_public_like_names',{p_annonce_id:news.id}).range(start,start+499);
   if(error)throw error;
   names.push(...data.map(row=>row.nom_affiche));if(data.length<500)return names;
  }
 });
 like.onclick=async()=>{
  if(!account?.user){signIn();return;}
  if(likeBusy||!account.canWrite)return;
  likeBusy=true;drawLike();status.textContent='';
  try{
   const {error}=await (liked?db.from('ei_public_news_likes').delete().eq('annonce_id',news.id).eq('auteur_id',account.user.id)
    :db.from('ei_public_news_likes').insert({annonce_id:news.id}));
   if(error&&error.code!=='23505')throw error;
   await refreshLikes();
  }catch{status.textContent='Réaction indisponible. Réessayez.';}
  finally{likeBusy=false;drawLike();}
 };
 form.onsubmit=async e=>{
  e.preventDefault();const contenu=field.value.trim();if(!contenu||!account?.canWrite)return;
  submit.disabled=true;formStatus.textContent='Publication…';
  try{
   const {error}=await db.from('ei_public_news_comments').insert({annonce_id:news.id,contenu});
   if(error)throw error;
   field.value='';formStatus.textContent='Commentaire publié.';
   await loadComments(true);
   try{await refreshCount();}catch{status.textContent='Commentaire enregistré. Actualisez pour mettre à jour le compteur.';}
  }catch{formStatus.textContent='Publication impossible. Votre texte est conservé, réessayez.';}
  finally{submit.disabled=false;}
 };
 const ready=(async()=>{
  account=await accountPromise;
  form.hidden=!account.canWrite;
  if(!account.user){
   const login=node('a','Connectez-vous pour commenter ou aimer cette annonce.');
   login.href='../connexion/?retour='+encodeURIComponent('/application/actualites/?id='+news.id+'&discussion=1');access.append(login);
  }else if(!account.canWrite)access.textContent='Votre compte dispose d’un accès en lecture seule.';
  try{await Promise.all([refreshLikes(),refreshCount()]);status.textContent='';}
  catch{status.textContent='Réactions indisponibles. Actualisez la page pour réessayer.';}
  drawLike();
 })();
 if(focus&&(target||new URLSearchParams(location.search).get('discussion')==='1')){
  discussion.hidden=false;toggle.setAttribute('aria-expanded','true');ready.then(()=>loadComments());
 }
 return ready;
}
