'use strict';
const params=new URLSearchParams(location.hash.slice(1));
history.replaceState(null,'',location.pathname);
if(window.opener&&params.get('state')){
 window.opener.postMessage({kind:'regpilot-return',state:params.get('state'),code:params.get('code')},location.origin);
 window.close();
}
