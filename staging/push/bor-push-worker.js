// Staging candidate only: not served by BOR or registered in production.
// Do not add a fetch handler, cache application data, or reveal incoming content.
// The sender may carry an opaque event ID in future; no payload is needed here.
self.addEventListener('push',event=>{
  event.waitUntil(self.registration.showNotification('BOR AI',{
    body:'Ada pembaruan baru. Buka BOR AI untuk melihatnya.',
    icon:'/icon-192.png'
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows){
      try{
        const url=new URL(client.url);
        // Prefer an existing BOR workspace without destroying its current state.
        if(url.origin===self.location.origin&&url.pathname==='/'){
          await client.focus();
          return;
        }
      }catch{}
    }
    // Never open an untrusted URL from the notification, payload or client.
    await self.clients.openWindow(new URL('/',self.location.origin).href);
  })());
});
