import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../docs/application/media-file.js',import.meta.url),'utf8');
const {normalizePublicationMedia:normalize}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const mp4=Uint8Array.from([0,0,0,24,...Buffer.from('ftypisom'),0,0,0,0,...Buffer.from('isommp42')]);
for(const mime of ['', 'application/octet-stream','video/mp4','video/mp4; codecs=avc1','video/x-m4v']){
 const file=new File([mp4],'depuis-android.mp4',{type:mime,lastModified:1234});
 const normalized=await normalize(file);assert.equal(normalized.type,'video/mp4');assert.equal(normalized.size,file.size);assert.equal(normalized.lastModified,1234);
 assert.deepEqual(new Uint8Array(await normalized.arrayBuffer()),mp4,'Aucune compression ou perte du contenu');
}
const examples=[['image/jpeg',[255,216,255,224]],['image/png',[137,80,78,71,13,10,26,10]],['image/webp',Buffer.from('RIFFabcdWEBP')],['video/quicktime',Buffer.from('\x00\x00\x00\x18ftypqt  ')],['video/webm',Uint8Array.from([26,69,223,163,...Buffer.from('doctype: webm')])]];
for(const [mime,bytes] of examples)assert.equal((await normalize(new File([Uint8Array.from(bytes)],'fichier',{type:'application/octet-stream'}))).type,mime);
await assert.rejects(normalize(new File([mp4],'fausse-photo.png',{type:'image/png'})),/correspond pas/);
await assert.rejects(normalize(new File(['<html>'],'faux.mp4',{type:'application/octet-stream'})),/Format non reconnu/);
await assert.rejects(normalize(new File([],'vide.mp4',{type:'video/mp4'})),/vide/);
await assert.rejects(normalize(new File([Buffer.from('\x00\x00\x00\x18ftypheic')],'heic.mp4',{type:''})),/Format non reconnu/);
console.log('[OK] Fichiers Android : MIME absent/générique/alias, contenu et date préservés, six formats, faux types et fichiers vides refusés');
