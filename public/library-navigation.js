(() => {
 const button=document.getElementById('sidebarLibrary'),profile=document.getElementById('userProfile');
 if(!button||!profile)return;
 let generation=0;
 function hide(){button.hidden=true;button.style.display='none';delete button.dataset.libraryMode}
 async function check(){
  const current=++generation;hide();
  if(profile.hidden)return;
  try{
   const r=await fetch('/api/account/library?limit=1',{credentials:'same-origin',cache:'no-store'});
   if(!r.ok)return;
   const data=await r.json();
   if(current!==generation||profile.hidden||![100000000,2000000000,5000000000].includes(data.quotaBytes)||!Array.isArray(data.files))return;
   button.dataset.libraryMode=Object.hasOwn(data,'availableBytes')?'doku':'main';
   button.hidden=false;button.style.removeProperty('display');
  }catch{}
 }
 button.addEventListener('click',()=>{if(!profile.hidden&&!button.hidden)location.assign('/library.html')});
 new MutationObserver(check).observe(profile,{attributes:true,attributeFilter:['hidden']});
 window.addEventListener('pagehide',()=>{generation++;hide()});
 window.addEventListener('pageshow',check);
 void check();
})();