// Enhance existing preference controls. The native selects retain the app's
// existing handlers; the visible UX never asks users to navigate OS dropdowns.
document.addEventListener("DOMContentLoaded",()=>{
 const root=document.getElementById("workspacePreferences");
 if(!root)return;
 const labels=window.BORLocale?.current==="id"?{themePreference:"Tampilan",densityPreference:"Kepadatan",motionPreference:"Gerakan",languagePreference:"Bahasa"}:{themePreference:"Appearance",densityPreference:"Density",motionPreference:"Motion",languagePreference:"Language"};
 const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el};
 const svgIcon=(name)=>{const svg=document.createElementNS("http://www.w3.org/2000/svg","svg"),use=document.createElementNS("http://www.w3.org/2000/svg","use");svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("width","18");svg.setAttribute("height","18");svg.setAttribute("aria-hidden","true");use.setAttribute("href","/workspace-icons.svg#"+name);svg.append(use);return svg};
 for(const id of Object.keys(labels)){
  const select=document.getElementById(id);if(!select)continue;
  const row=make("section","qf-preference qf-"+id), title=make("h4",null,labels[id]);title.id=id+"VisualLabel";row.setAttribute("aria-labelledby",title.id);
  const original=select.parentElement;original.replaceWith(row);row.append(title,select);select.hidden=true;
  const group=make("div",id==="themePreference"?"qf-theme-choices":"qf-choice-group");group.setAttribute("role","group");group.setAttribute("aria-labelledby",title.id);
  let buttons=[];
  for(const option of select.options){
   const btn=make("button","qf-choice");btn.type="button";btn.dataset.value=option.value;
   if(id==="themePreference"){
    const picture=make("span","qf-theme-mini "+(option.value==="graphite"?"qf-mini-graphite":option.value==="dark"?"qf-mini-dark":option.value==="auto"?"qf-mini-auto":"qf-mini-light"));
    picture.setAttribute("aria-hidden","true");picture.append(make("i","qf-mini-side"),make("i","qf-mini-line"),make("i","qf-mini-bubble"),make("i","qf-mini-composer"));btn.append(picture);
   }
   btn.append(make("span",null,option.textContent.replace(/^🌐\s*/,"")));btn.addEventListener("click",()=>{select.value=option.value;select.dispatchEvent(new Event("change",{bubbles:true}));sync();if(id==="languagePreference")drawer.open=false;});group.append(btn);buttons.push(btn);
  }
  let drawer;
  const sync=()=>{for(const button of buttons)button.setAttribute("aria-pressed",String(button.dataset.value===select.value));if(drawer)drawer.querySelector(".qf-language-label").textContent=select.selectedOptions[0]?.textContent.replace(/^🌐\s*/,"")||"";};
  if(id==="languagePreference"){
   drawer=make("details","qf-language-list");const summary=make("summary");summary.append(make("span","qf-language-label"),svgIcon("chevron"));drawer.append(summary,group);row.append(drawer);
  }else row.append(group);
  select.addEventListener("change",sync);sync();
 }
});
