// Offline fixture preparation. No live inference, account credentials or network.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "@playwright/test";
import { routeArithmetic } from "../src/arithmetic-verifier.js";

const data=JSON.parse(await readFile(new URL("./vision-quality-cases.json",import.meta.url),"utf8"));
const out=resolve(process.argv[2] || "evaluation-output/vision-quality");
await mkdir(out,{recursive:true});
const manifest=[];
let browser;
try {
  for(const item of data.cases){
    if(!/^[a-z0-9-]{1,80}$/.test(item.id))throw Error("Invalid fixture id");
    if(!item.source){
      const result=routeArithmetic(item.prompt);
      if(result?.display!==item.expected.display)throw Error("Calculator mismatch: "+item.id);
      manifest.push({id:item.id,language:item.language,prompt:item.prompt,offlineCalculator:"pass"});
      continue;
    }
    browser??=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1080,height:800},deviceScaleFactor:1});
    try {
      await page.setContent('<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff;color:#111;font:25px/1.7 Arial,sans-serif}main{padding:40px;max-width:1000px}p{margin:0 0 12px;overflow-wrap:anywhere}</style></head><body><main></main></body></html>');
      await page.evaluate(lines=>{
        const main=document.querySelector("main");
        for(const line of lines){const p=document.createElement("p");p.textContent=line;main.append(p);}
      },item.source);
      const filename=item.id+".jpg";
      await page.locator("main").screenshot({path:join(out,filename),type:"jpeg",quality:92});
      manifest.push({id:item.id,language:item.language,prompt:item.prompt,image:filename,liveStatus:"not_run"});
    }finally{await page.close();}
  }
}finally{await browser?.close();}
await writeFile(join(out,"manifest.json"),JSON.stringify({version:1,cases:manifest},null,2)+"\n");
await writeFile(join(out,"answer-key.json"),JSON.stringify(data.cases.map(({id,expected,mustNot})=>({id,expected,mustNot})),null,2)+"\n");
console.log(JSON.stringify({out,fixtures:manifest.length,liveInferenceCalls:0},null,2));
