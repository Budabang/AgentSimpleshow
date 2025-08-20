/* ---------------------------------------------------------
   Einfache Web‑Speech‑API‑Implementierung
--------------------------------------------------------- */
let recognition, listening=false;

/* Fallback Firefox */
if(navigator.userAgent.includes("Firefox")){
  recognition = new SpeechRecognition();
}else{
  recognition = new webkitSpeechRecognition();
}
recognition.continuous = false;
recognition.interimResults = false;

/* ---------------------------------------------------------
   Start / Stop  (wird aus main.js aufgerufen)
   Übergabe: textarea‑Element, Mic‑Button
--------------------------------------------------------- */
export function toggleStartStop(txtArea, micBtn){

  /* Sprache aus Dropdown übernehmen */
  const lang = document.getElementById("langSelect").value || "en_US";
  recognition.lang = lang.replace("_","-");

  if(listening){                     /* ===== STOP ===== */
    recognition.stop();
    listening=false;
    micBtn.classList.remove("recording");
    micBtn.innerHTML = `<span class="material-symbols-outlined">mic</span>`;
    txtArea.focus();
    return;
  }

  /* ===== START ===== */
  txtArea.value="";
  recognition.start();
  listening=true;
  micBtn.classList.add("recording");
  micBtn.innerHTML="&#x23F9;"; /* Stop‑Symbol */

  recognition.onresult = e=>{
    if(!e.results?.[0]) return;
    const text = e.results[0][0].transcript.trim();
    txtArea.value = text;
    // Automatisch absenden nach Spracheingabe
    if(listening) {
      const event = new Event('speech-input-complete');
      txtArea.dispatchEvent(event);
    }
  };
  recognition.onerror  = e=>console.warn("Speech API:",e);
  recognition.onend    = ()=>{              /* Auto‑Stop */
    listening=false;
    micBtn.classList.remove("recording");
    micBtn.innerHTML = `<span class="material-symbols-outlined">mic</span>`;
  };
}
