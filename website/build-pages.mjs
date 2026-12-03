import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const src=fileURLToPath(new URL('.',import.meta.url));
const out=resolve(process.argv[2] || '../docs');
await mkdir(join(out,'brand'),{recursive:true});
const read=name=>readFile(join(src,name),'utf8');
const html=(await read('interactive-demo.html')).replace('href="/brand/theme.css"','href="./theme.css"')
  .replace('class="brand" href="/"','class="brand" href="./"')
  .replace('<!-- dashboard-link -->','<a class="primary sign" href="https://lojain-ehab.github.io/MedFlow-Pharmacy/">Dashboard</a>')
  .replace('<script>','<script src="./pages-demo.js"></script>\n<script>');
await writeFile(join(out,'index.html'),html);
await writeFile(join(out,'theme.css'),(await read('medflow.css')).replaceAll("url('/brand/","url('./brand/"));
await copyFile(join(src,'pages-demo.js'),join(out,'pages-demo.js'));
for(const file of ['light.jpg','dark.jpg','light-square.jpg','dark-square.jpg']) await copyFile(join(src,'brand',file),join(out,'brand',file));
const response=await fetch('http://127.0.0.1:3102/demo/products?mode=demo');
if(!response.ok)throw Error('Start the configured local shop before building the Pages catalog.');
const rows=await response.json();
if(!rows.length)throw Error('Empty catalog');
await writeFile(join(out,'products.json'),JSON.stringify(rows.map(({id,name,description,price})=>({id,name,description,price}))));
await writeFile(join(out,'.nojekyll'),'');
console.log('Built Pages shop with '+rows.length+' products.');
