import {graphRead,officeItems,type OfficeView,type MicrosoftSetup} from '../desk-microsoft';
const base64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const random=()=>base64(crypto.getRandomValues(new Uint8Array(32)));
export async function readOffice(setup:MicrosoftSetup,kind:OfficeView,signal:AbortSignal){
 if(location.protocol!=='https:'&&location.hostname!=='localhost')throw Error('Microsoft requires a secure workspace.');
 const popup=window.open('about:blank','_blank','popup,width=520,height=680');
 if(!popup)throw Error('Allow sign-in pop-ups for this workspace.');
 try{
  const {scope,url}=graphRead(kind,setup);
  const state=random(),verifier=random();
  const challenge=base64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const authority='https://login.microsoftonline.com/'+encodeURIComponent(setup.tenant)+'/oauth2/v2.0/';
  const auth={client_id:setup.client,redirect_uri:location.origin+'/microsoft-return.html',scope};
  const code=await new Promise<string>((resolve,reject)=>{
   const timer=setTimeout(cancel,120000);
   const poll=setInterval(()=>{if(popup.closed)cancel();},1200);
   function clear(){clearTimeout(timer);clearInterval(poll);window.removeEventListener('message',receive);signal.removeEventListener('abort',cancel);}
   function cancel(){clear();reject(Error('Sign-in cancelled or expired.'));}
   function receive(event:MessageEvent){
    if(event.origin!==location.origin||event.source!==popup||event.data?.kind!=='regpilot-return'||event.data.state!==state)return;
    clear();
    if(typeof event.data.code==='string'&&event.data.code)resolve(event.data.code);
    else reject(Error('Microsoft access was declined.'));
   }
   if(signal.aborted)return cancel();
   signal.addEventListener('abort',cancel,{once:true});window.addEventListener('message',receive);
   popup.location.replace(authority+'authorize?'+new URLSearchParams({...auth,response_type:'code',response_mode:'fragment',prompt:'select_account',code_challenge:challenge,code_challenge_method:'S256',state}));
  });
  const options={credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])} as const;
  const exchange=await fetch(authority+'token',{...options,method:'POST',body:new URLSearchParams({...auth,code,grant_type:'authorization_code',code_verifier:verifier})});
  if(!exchange.ok)throw Error('Microsoft could not complete sign-in. Check the SPA registration and consent.');
  const token=(await exchange.json()).access_token;
  if(typeof token!=='string'||!token)throw Error('Microsoft access unavailable.');
  const response=await fetch(url,{...options,headers:{Authorization:'Bearer '+token,Prefer:'IdType="ImmutableId"'}});
  if(!response.ok)throw Error(response.status===429?'Microsoft is throttling requests. Try again later.':'Unable to read these items. Check the account and delegated permissions.');
  const data=await response.json();
  const items=await officeItems(kind,setup,data);
  return {items,more:!!data['@odata.nextLink']||data.value.length>25};
 }finally{popup.close();}
}
