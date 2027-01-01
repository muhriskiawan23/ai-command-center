/* Display preference only; no messages, account data or credits are stored. */
(() => {
  let preference="dark";
  try { preference=localStorage.getItem("borai-theme-preference")||"dark"; } catch {}
  if(!["light","dark","auto"].includes(preference))preference="dark";
  const apply=()=>{
    const theme=preference==="auto"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):preference;
    document.documentElement.dataset.theme=theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",theme==="dark"?"#07090f":"#f6f8fc");
  };
  window.BORTheme={get preference(){return preference;},set(value){
    if(!["light","dark","auto"].includes(value))return;
    preference=value;try{localStorage.setItem("borai-theme-preference",value);}catch{}apply();
  }};
  apply();matchMedia("(prefers-color-scheme: dark)").addEventListener("change",apply);
})();
