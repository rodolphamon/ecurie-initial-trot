import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const source=read('../../docs/application/video-compression.js');
const {VIDEO_THRESHOLD_BYTES,needsVideoCompression,videoSettings,compressPublicationVideo}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
assert.equal(VIDEO_THRESHOLD_BYTES,3000000);
assert.equal(needsVideoCompression({size:3000000,type:'video/mp4'}),false);
assert.equal(needsVideoCompression({size:3000001,type:'video/mp4'}),true);
assert.equal(needsVideoCompression({size:100,type:'video/quicktime'}),true);
const tiny={size:123,type:'video/mp4'};
assert.equal(await compressPublicationVideo(tiny),tiny);
assert.deepEqual(videoSettings(1920,1080,60),{width:960,height:540,bitrate:600000});
assert.deepEqual(videoSettings(1080,1920,60),{width:540,height:960,bitrate:600000});
assert.deepEqual(videoSettings(320,240,60),{width:320,height:240,bitrate:600000});
const rate=videoSettings(3840,2160,600).bitrate;
assert.ok(rate>0&&(rate+80000)*600/8<=35*1024*1024);
for(const [w,h,d] of [[0,1080,10],[1920,0,10],[1920,1080,Infinity],[1920,1080,601]])
 assert.throws(()=>videoSettings(w,h,d));
assert.match(source,/canvas\.captureStream\(25\)/);
assert.match(source,/dest\.stream\.getAudioTracks\(\)/);
assert.match(source,/result\.size<file\.size/);
for(const path of ['../../docs/application/administration/actualites/index.html','../../docs/application/espace-entraineurs/index.html']){
 const html=read(path);
 assert.ok(html.includes('video-compression.js'));
 assert.ok(html.indexOf('await compressPublicationVideo')>0&&html.indexOf('await compressPublicationVideo')<html.indexOf('.upload('));
}
console.log('[OK] Compression vidéo : seuil 3 Mo, orientation, résolution, débit, MOV, audio, petits fichiers intacts et intégration des deux formulaires');
