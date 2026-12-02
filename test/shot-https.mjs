import { writeFileSync, readFileSync } from 'node:fs'
const PORT='9263', BASE='http://127.0.0.1:8443'
const token=readFileSync('C:/Users/a4830/AppData/Local/Temp/stoken.txt','utf8').trim()
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms))
const targets=await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page=targets.find(t=>t.type==='page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r=>ws.addEventListener('open',r,{once:true}))
let seq=0;const pending=new Map()
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}})
const send=(m,p={},ms=20000)=>new Promise((res,rej)=>{const i=++seq;pending.set(i,res);ws.send(JSON.stringify({id:i,method:m,params:p}));setTimeout(()=>{if(pending.has(i)){pending.delete(i);rej(new Error(m+' timeout'))}},ms)})
const ev=async(x,ms)=>{const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true},ms);if(r.result?.exceptionDetails)return 'EXC:'+String(r.result.exceptionDetails.exception?.description).slice(0,120);return r.result?.result?.value}
try{
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
  await send('Page.navigate',{url:BASE+'/'});await sleep(1400)
  await send('Network.setCookie',{name:'dshr',value:token,url:BASE+'/',path:'/',httpOnly:true})
  await send('Page.navigate',{url:BASE+'/?v='+Date.now()});await sleep(2800)
  await ev('document.querySelector("[data-tab=settings]").click()');await sleep(1200)
  console.log('协议:',await ev('document.getElementById("opSecure").textContent'))
  console.log('提示:',await ev('document.getElementById("opSecureHint").textContent'))
  const r=await send('Page.captureScreenshot',{format:'png'},20000)
  writeFileSync('test/https-settings.png',Buffer.from(r.result.data,'base64'))
  console.log('shot ok')
}catch(e){console.log('ERR',e.message)}finally{ws.close()}
