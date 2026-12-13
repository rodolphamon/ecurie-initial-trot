// Compression locale commune : aucun média n'est envoyé à un service externe.
export const VIDEO_THRESHOLD_BYTES=3*1000*1000;
const MAX_MEDIA_BYTES=40*1024*1024;
const VIDEO_TARGET_BYTES=35*1024*1024;
export const MAX_SOURCE_VIDEO_BYTES=500*1024*1024;
export const needsVideoCompression=file=>!!file&&(file.size>VIDEO_THRESHOLD_BYTES||file.type==='video/quicktime');
export function videoSettings(width,height,duration){
 if(![width,height,duration].every(n=>Number.isFinite(n)&&n>0)||duration>600)throw Error('Dimensions ou durée vidéo incorrectes.');
 const scale=Math.min(1,960/Math.max(width,height),540/Math.min(width,height));
 return {width:Math.max(2,Math.floor(width*scale/2)*2),height:Math.max(2,Math.floor(height*scale/2)*2),bitrate:Math.min(600000,Math.floor(VIDEO_TARGET_BYTES*8/duration)-80000)};
}
export async function compressPublicationVideo(file,report=()=>{}){
 if(!needsVideoCompression(file))return file;
 const Audio=window.AudioContext||window.webkitAudioContext;
 const canvas=document.createElement('canvas');
 if(!Audio||!window.MediaRecorder||!canvas.captureStream)throw Error('Compression vidéo non disponible sur ce navigateur. Ouvrez l’application dans Chrome ou Safari à jour, ou envoyez une vidéo déjà optimisée de 3 Mo maximum.');
 if(file.size>MAX_SOURCE_VIDEO_BYTES)throw Error('Vidéo source de plus de 500 Mo. Réduisez sa définition avant l’envoi.');
 const video=document.createElement('video');video.playsInline=true;video.preload='auto';
 video.style.cssText='position:fixed;left:-10px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none';
 const url=URL.createObjectURL(file);let audio,stream,rec,raf,timer,metadataTimer,source,dest,interrupt;
 document.body.append(video);
 try{
  audio=new Audio();
  // Démarrer l'audio dans le geste utilisateur et conserver la piste sonore.
  const resumed=audio.resume();resumed.catch(()=>{});
  video.src=url;
  await Promise.race([new Promise((resolve,reject)=>{
   if(video.readyState>=2)return resolve();
   video.addEventListener('loadeddata',resolve,{once:true});
   video.addEventListener('error',()=>reject(Error('Vidéo illisible sur cet appareil.')),{once:true});
  }),new Promise((_,reject)=>{metadataTimer=setTimeout(()=>reject(Error('Impossible de lire la vidéo.')),20000)})]);
  clearTimeout(metadataTimer);
  const duration=video.duration;
  if(!Number.isFinite(duration)||duration<=0||!video.videoWidth||!video.videoHeight)throw Error('Durée ou dimensions vidéo inconnues.');
  if(duration>600)throw Error('Pour une vidéo de plus de 10 minutes, envoyez plusieurs séquences.');
  const settings=videoSettings(video.videoWidth,video.videoHeight,duration);
  canvas.width=settings.width;canvas.height=settings.height;
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw Error('Compression vidéo indisponible.');
  ctx.drawImage(video,0,0,canvas.width,canvas.height);
  stream=canvas.captureStream(25);
  await Promise.race([resumed,new Promise((_,reject)=>{metadataTimer=setTimeout(()=>reject(Error('Son indisponible. Réessayez sans quitter cet écran.')),5000)})]);clearTimeout(metadataTimer);
  if(audio.state!=='running')throw Error('Son indisponible. Réessayez sans quitter cet écran.');
  source=audio.createMediaElementSource(video);dest=audio.createMediaStreamDestination();source.connect(dest);
  for(const track of dest.stream.getAudioTracks())stream.addTrack(track);
  const formats=['video/mp4;codecs=avc1.42001E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm'];
  for(const mimeType of formats){if(!MediaRecorder.isTypeSupported(mimeType))continue;try{rec=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:settings.bitrate,audioBitsPerSecond:80000});break}catch(_){}}
  if(!rec)throw Error('Aucun format vidéo compatible avec cet appareil.');
  const chunks=[];let total=0,completed=false;
  const result=await new Promise((resolve,reject)=>{
   let settled=false;
   const fail=msg=>{if(settled)return;settled=true;reject(Error(msg));};
   interrupt=()=>{if(document.hidden)fail('Compression interrompue : gardez l’application ouverte et réessayez.');};
   document.addEventListener('visibilitychange',interrupt);
   rec.ondataavailable=e=>{if(e.data.size){chunks.push(e.data);total+=e.data.size;}if(total>MAX_MEDIA_BYTES)fail('Vidéo encore trop lourde après compression. Réduisez sa définition.');};
   rec.onerror=()=>fail('Compression vidéo impossible sur cet appareil.');
   rec.onstop=()=>{
    if(settled)return;
    if(!completed)return fail('Compression interrompue. Réessayez.');
    const mime=(rec.mimeType||chunks[0]?.type||'').split(';')[0];
    if(!['video/mp4','video/webm'].includes(mime)||!total||total>MAX_MEDIA_BYTES)return fail('Vidéo compressée invalide ou trop lourde.');
    settled=true;resolve(new File(chunks,(file.name||'video').replace(/\.[^.]+$/,'')+(mime==='video/mp4'?'.mp4':'.webm'),{type:mime}));
   };
   video.addEventListener('ended',()=>{completed=true;ctx.drawImage(video,0,0,canvas.width,canvas.height);if(rec.state==='recording')rec.stop();},{once:true});
   video.addEventListener('error',()=>fail('Lecture vidéo interrompue.'),{once:true});
   function draw(){if(settled||completed)return;try{ctx.drawImage(video,0,0,canvas.width,canvas.height);report(Math.min(99,Math.round(video.currentTime/duration*100)));raf=requestAnimationFrame(draw);}catch(_){fail('Compression vidéo impossible.');}}
   timer=setTimeout(()=>fail('Compression trop longue ou interrompue. Réessayez avec l’écran allumé.'),(duration+45)*1000);
   try{rec.start(1000);video.play().then(draw).catch(()=>fail('Lecture vidéo bloquée. Réessayez.'));}catch(_){fail('Impossible de démarrer la compression.');}
  });
  // Ne jamais augmenter le poids ni envoyer un original dépassant la limite.
  const optimized=result.size<file.size||file.type==='video/quicktime'?result:file;
  if(optimized.size>MAX_MEDIA_BYTES)throw Error('Vidéo encore trop lourde après compression. Envoyez une séquence plus courte.');
  report(100);
  return optimized;
 }finally{
  clearTimeout(timer);clearTimeout(metadataTimer);cancelAnimationFrame(raf);
  if(interrupt)document.removeEventListener('visibilitychange',interrupt);
  if(rec&&rec.state!=='inactive'){try{rec.stop()}catch(_){}}
  video.pause();stream?.getTracks().forEach(t=>t.stop());dest?.stream.getTracks().forEach(t=>t.stop());source?.disconnect();
  if(audio&&audio.state!=='closed')audio.close().catch(()=>{});
  video.removeAttribute('src');video.load();video.remove();URL.revokeObjectURL(url);
 }
}
