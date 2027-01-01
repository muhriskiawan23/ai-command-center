/* Display preference only; no messages, account data or credits are stored. */
(() => {
  let preference="light";
  try { preference=localStorage.getItem("borai-theme-preference")||"light"; } catch {}
  if(!["light","dark","auto"].includes(preference))preference="light";
  const apply=()=>{
    const theme=preference==="auto"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):preference;
    document.documentElement.dataset.theme=theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",theme==="dark"?"#181a1f":"#ffffff");
  };
  window.BORTheme={get preference(){return preference;},set(value){
    if(!["light","dark","auto"].includes(value))return;
    preference=value;try{localStorage.setItem("borai-theme-preference",value);}catch{}apply();
  }};
  apply();matchMedia("(prefers-color-scheme: dark)").addEventListener("change",apply);
  // Display preferences only. No account, chat, model, or billing state.
  const densityKey="borai-density-preference",motionKey="borai-motion-preference";
  const densities=["adaptive","comfortable","compact"],motions=["adaptive","standard","reduced"];
  const read=(key,allowed)=>{try{const v=localStorage.getItem(key);return allowed.includes(v)?v:"adaptive";}catch{return "adaptive";}};
  const save=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
  let density=read(densityKey,densities),motion=read(motionKey,motions);
  const osReduced=matchMedia("(prefers-reduced-motion: reduce)");
  const applyDisplay=()=>{
    document.documentElement.dataset.density=density;
    document.documentElement.dataset.motion=osReduced.matches||motion==="reduced"?"reduced":"standard";
  };
  window.BORDisplay={get density(){return density;},get motion(){return motion;},
    setDensity(value){if(!densities.includes(value))return;density=value;save(densityKey,value);applyDisplay();},
    setMotion(value){if(!motions.includes(value))return;motion=value;save(motionKey,value);applyDisplay();}
  };
  applyDisplay();osReduced.addEventListener("change",applyDisplay);
})();
