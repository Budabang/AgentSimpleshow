/* -----------------------------------------------------------
   Toggle Chat History
----------------------------------------------------------- */
window.toggleChatHistory = function() {
  const history = document.querySelector('.chat-history');
  history.classList.toggle('open');
}

window.toggleResourceFeed = function() {
  const feed = document.querySelector('.resource-feed');
  feed.classList.toggle('open');
}

/* -----------------------------------------------------------
   1) Session‑ID einmalig pro Browser‑Tab
----------------------------------------------------------- */
let sessionId = localStorage.getItem("convId");
if(!sessionId){
  sessionId = crypto.randomUUID();
  localStorage.setItem("convId", sessionId);
}

/* -----------------------------------------------------------
   2) Imports / Konstanten
----------------------------------------------------------- */
import "./style.css";
import * as sdk from "@d-id/client-sdk";
import { toggleStartStop } from "./webSpeechAPI.js";

const agentId = "v2_agt_84AoUhxT";
const auth    = { type:"key",
  clientKey:"YXV0aDB8Njc2MjdhN2I1MzJjNTllZjBmZDE2YzgwOnJOSjc5V2g3OVNxOXZCUGxaV212aw==" };

const REPLIT_BASE = window.location.origin;

/* -----------------------------------------------------------
   3) DOM‑Elemente
----------------------------------------------------------- */
const videoElement    = document.querySelector("#videoElement");
const idleVideo       = document.querySelector("#idleVideo");
const textArea        = document.querySelector("#textArea");
const connectionLabel = document.querySelector("#connectionLabel");
const micButton       = document.getElementById("speechButton");
const reconnectButton = document.querySelector("#reconnectButton");
const form = document.getElementById("registrationForm"); 
const sendButton = document.getElementById("sendButton");

/* Video-Element-Setup - WICHTIG: muted=false für Audio */
function setupVideoElement(video, muted = false) {
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");
  video.setAttribute("autoplay", "true");
  video.setAttribute("muted", muted ? "true" : "false");
  video.style.backgroundColor = "transparent";
  
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.disablePictureInPicture = true;
  video.controls = false;
}

setupVideoElement(videoElement, false); // Speak video - Audio aktiviert
setupVideoElement(idleVideo, true);     // Idle video - stumm

// Disable submit button initially
const submitButton = form.querySelector('button[type="submit"]');
submitButton.disabled = true;

/* -----------------------------------------------------------
   4) State
----------------------------------------------------------- */
let srcObject = null;
let agentManager = null;
let speakEventCount = 0;
let userData = null;
let inactivityTimer = null;
let inactivityWarningTimer = null;
let isInactivityWarningShown = false;
let idleVideoUrl = null;
let isSpeaking = false;
let currentSpeakTimeout = null; // Track timeout für cleanup

function resetInactivityTimer() {
  clearTimeout(inactivityTimer);
  clearTimeout(inactivityWarningTimer);
  isInactivityWarningShown = false;

  inactivityTimer = setTimeout(() => {
    fetch("https://lukasdemski.app.n8n.cloud/webhook/simpleshow-avatar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ 
        sessionId, 
        text: "User 60 Sekunden Timeout", 
        userData 
      })
    }).catch(console.error);
    isInactivityWarningShown = true;

    inactivityWarningTimer = setTimeout(() => {
      const chatInterface = document.getElementById("chatInterface");
      const form = document.getElementById("registrationForm");
      chatInterface.classList.add("hidden");
      form.classList.remove("hidden");
      userData = null;

      const messageHistory = document.getElementById('messageHistory');
      messageHistory.innerHTML = '';

      fetch("https://lukasdemski.app.n8n.cloud/webhook/simpleshow-avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          sessionId, 
          text: "chat shutdown 120sec", 
          userData 
        })
      }).catch(console.error);
    }, 60000);
  }, 60000);
}

/* -----------------------------------------------------------
   5) Helper Functions - Layered Video-Logik
----------------------------------------------------------- */
function showIdleVideo() {
  if (!idleVideoUrl) return;

  console.log("🎭 Setting up idle video background");
  idleVideo.src = idleVideoUrl;
  idleVideo.loop = true;
  idleVideo.muted = true;
  idleVideo.play().catch(err => {
    console.warn("Idle video play failed:", err);
  });
}

function showStreamVideo() {
  if (!srcObject) {
    console.error("No stream object available!");
    return;
  }

  console.log("📹 Showing stream video overlay");
  videoElement.srcObject = srcObject;
  videoElement.loop = false;
  videoElement.muted = false; // Unmute für Audio
  videoElement.classList.add("active");
  videoElement.play().catch(err => {
    console.error("Stream play failed:", err);
  });
}

function hideStreamVideo() {
  console.log("🎭 Hiding stream video overlay");
  videoElement.classList.remove("active");
  videoElement.pause();
  videoElement.srcObject = null;
}

/* -----------------------------------------------------------
   6) SDK‑Callbacks
----------------------------------------------------------- */
const callbacks = {
  onSrcObjectReady(stream) { 
    console.log("🎥 Stream ready:", stream);
    srcObject = stream;

    // Zeige idle video wenn nicht am Sprechen
    if (!isSpeaking && idleVideoUrl) {
      setTimeout(() => showIdleVideo(), 500);
    }
  },

  onConnectionStateChange(state) {
    console.log("🔄 Connection state:", state);
    connectionLabel.innerText = (state === "connected") ? "Online" : "Offline";
    sendButton.disabled = state !== "connected";
    const submitButton = form.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = state !== "connected";

    // Reset speak state bei disconnect
    if (state === "disconnected" || state === "failed") {
      speakEventCount = 0;
      isSpeaking = false;
      clearTimeout(currentSpeakTimeout);
    }
  },

  onVideoStateChange(state) {
    console.log("🎞️ Video State:", state);
    // Nutze diese States als zusätzliche Indikatoren, aber unterbreche NICHT das Sprechen
    if (state === "START") {
      console.log("📢 Video START detected");
    } else if (state === "STOP") {
      console.log("🔇 Video STOP detected - but NOT interrupting speech");
      // WICHTIG: Hier NICHT das Sprechen unterbrechen!
      // Video State STOP bedeutet nicht unbedingt Ende des Sprechens
    }
  },

  onError(err) { 
    console.error("❌ SDK Error:", err);
    connectionLabel.innerText = "Fehler";
    // Reset speak state bei Fehler
    speakEventCount = 0;
    isSpeaking = false;
    clearTimeout(currentSpeakTimeout);
  }
};

/* -----------------------------------------------------------
   7) SSE → Avatar spricht - KRITISCHER FIX
----------------------------------------------------------- */
if(!window.__avatarEventSource){
  window.__avatarEventSource = new EventSource(`${REPLIT_BASE}/events`);

  // Debug SSE Verbindung
  window.__avatarEventSource.onopen = () => {
    console.log("✅ SSE Connection opened");
  };

  window.__avatarEventSource.onerror = (error) => {
    console.error("❌ SSE Connection error:", error);
  };

  window.__avatarEventSource.addEventListener("resource", e => {
    const data = JSON.parse(e.data);
    console.log("📚 Resource event received:", data);
    
    if(data.sessionId !== sessionId) {
      console.log("Resource session ID mismatch:", data.sessionId, "vs", sessionId);
      return;
    }

    const resourceFeed = document.getElementById('resourceFeed');
    const resourceFeedContainer = document.querySelector('.resource-feed');
    resourceFeedContainer.style.display = 'block';
    resourceFeedContainer.classList.add('open');
    const resourceItem = document.createElement('div');
    resourceItem.className = 'resource-item';
    resourceItem.innerHTML = `
      <h3>${data.title}</h3>
      <div class="resource-image-container">
        ${data.imageUrl ? `<img src="${processImageUrl(data.imageUrl)}" alt="${data.title}" onerror="handleImageError(this)" loading="lazy">` : ''}
      </div>
      <a href="${data.url}" target="_blank">${data.url}</a>
    `;

    function processImageUrl(url) {
      if (!url) return '';
      if (url.includes('drive.google.com')) {
        const fileId = url.match(/[-\\w]{25,}/);
        if (fileId) {
          return `https://drive.google.com/uc?id=${fileId[0]}&export=download`;
        }
      }
      return url;
    }

    function handleImageError(img) {
      console.error('Fehler beim Laden des Bildes:', img.src);
      img.parentElement.style.display = 'none';
      if (img.src.includes('drive.google.com')) {
        const fileId = img.src.match(/id=([-\\w]{25,})/);
        if (fileId) {
          img.src = `https://drive.google.com/thumbnail?id=${fileId[1]}`;
          img.parentElement.style.display = 'block';
        }
      }
    }
    resourceFeed.insertBefore(resourceItem, resourceFeed.firstChild);
    document.querySelector('.resource-feed').classList.add('open');
  });

  window.__avatarEventSource.addEventListener("speak", async e => {
    const data = JSON.parse(e.data);
    console.log("📢 SPEAK EVENT RECEIVED:", data);
    console.log("📢 Current sessionId:", sessionId, "Event sessionId:", data.sessionId);

    // Session ID Check - WICHTIG: Relaxed matching
    if(data.sessionId && data.sessionId !== sessionId) {
      console.warn("⚠️ Session ID mismatch - Event:", data.sessionId, "Current:", sessionId);
      // Don't return, continue anyway for debugging
    }

    // Force reset if needed
    if(speakEventCount > 0) {
      console.log("🔄 Force reset speak count from", speakEventCount, "to 0");
      speakEventCount = 0;
      isSpeaking = false;
      if (currentSpeakTimeout) {
        clearTimeout(currentSpeakTimeout);
        currentSpeakTimeout = null;
      }
    }

    if(!agentManager) {
      console.error("❌ AgentManager not ready, cannot speak");
      return;
    }

    if(!data.text || data.text.trim().length === 0) {
      console.error("❌ No text to speak");
      return;
    }

    speakEventCount++;
    connectionLabel.innerText = "Spricht…";
    isSpeaking = true;

    console.log("🎯 Starting speech process for:", data.text.substring(0, 50) + "...");

    // Finish function definieren
    const finish = () => { 
      console.log("🏁 Speech process finished");
      connectionLabel.innerText = "Online"; 
      speakEventCount = 0;
      isSpeaking = false;

      // Clear timeout
      if (currentSpeakTimeout) {
        clearTimeout(currentSpeakTimeout);
        currentSpeakTimeout = null;
      }

      // Hide stream video overlay nach kurzer Verzögerung
      setTimeout(() => {
        if (!isSpeaking) {
          console.log("🎭 Hiding stream video overlay");
          hideStreamVideo();
        }
      }, 1000);
    };

    // Message SOFORT zum Chat hinzufügen
    try {
      await addMessageToHistory('Agent', data.text);
      console.log("✅ Message added to chat history");
    } catch(err) {
      console.error("❌ Failed to add message to history:", err);
    }

    try {
      console.log("🎙️ Calling agentManager.speak()");

      // Zeige Stream Video
      showStreamVideo();

      // Kurze Verzögerung für Video-Stabilisierung
      await new Promise(resolve => setTimeout(resolve, 200));

      // Speak aufrufen
      const speakResult = await agentManager.speak({ 
        type: "text", 
        input: data.text.trim()
      });

      console.log("🎤 Speak result received:", typeof speakResult, speakResult);

      // Event handling für speak result
      if(speakResult && typeof speakResult.on === "function") {
        console.log("✅ Speak result has event handlers");
        let hasStarted = false;
        let speechFinished = false;

        speakResult.on("start", () => {
          console.log("🎬 Speech started via event");
          hasStarted = true;
          
          // Ensure video is showing
          showStreamVideo();

          // Dynamic timeout based on text length
          const words = data.text.split(/\s+/).length;
          const estimatedTime = Math.max(8000, (words / 2.5) * 1000); // Min 8 sec, ~2.5 words/sec
          const maxTimeout = Math.min(45000, estimatedTime + 15000); // Max 45 sec, + 15 sec buffer

          console.log(`⏱️ Setting timeout: ${maxTimeout}ms for ${words} words`);

          // Clear existing timeout
          if (currentSpeakTimeout) {
            clearTimeout(currentSpeakTimeout);
          }

          // Set new timeout
          currentSpeakTimeout = setTimeout(() => {
            if (!speechFinished) {
              console.log("⏱️ Timeout reached - finishing speech");
              speechFinished = true;
              finish();
            }
          }, maxTimeout);
        });

        speakResult.on("stop", () => {
          console.log("🛑 Speech stopped via event");
          if (hasStarted && !speechFinished) {
            speechFinished = true;
            finish();
          }
        });

        speakResult.on("error", (err) => {
          console.error("❌ Speech error event:", err);
          if (!speechFinished) {
            speechFinished = true;
            finish();
          }
        });

        // Fallback if start doesn't trigger
        setTimeout(() => {
          if (!hasStarted && !speechFinished) {
            console.log("⚠️ Speech didn't start within 5 seconds, finishing");
            speechFinished = true;
            finish();
          }
        }, 5000);

      } else {
        // No event handlers - use longer fallback timeout
        console.log("⚠️ No event handlers available, using fallback timeout");
        const words = data.text.split(/\s+/).length;
        const estimatedTime = Math.max(12000, (words / 2.5) * 1000); // Min 12 sec
        const fallbackTimeout = Math.min(60000, estimatedTime + 20000); // Max 60 sec
        
        console.log(`⏱️ Fallback timeout: ${fallbackTimeout}ms for ${words} words`);
        currentSpeakTimeout = setTimeout(() => {
          console.log("⏱️ Fallback timeout - finishing");
          finish();
        }, fallbackTimeout);
      }

    } catch(error) { 
      console.error("❌ Speak error:", error.name, error.message);
      if(error.stack) console.error("Stack:", error.stack);
      finish(); 
    }
  });

  // Debug: Listen to all events
  window.__avatarEventSource.addEventListener("message", e => {
    console.log("📨 Generic SSE message:", e);
  });
}

async function addMessageToHistory(role, content) {
  const messageHistory = document.getElementById('messageHistory');
  const messageDiv = document.createElement('div');
  messageDiv.className = 'chat-message';
  messageDiv.innerHTML = `
    <div class="role">${role}</div>
    <div class="content">${content}</div>
  `;
  messageHistory.appendChild(messageDiv);
  messageHistory.scrollTop = messageHistory.scrollHeight;

  if (userData && userData.id) {
    try {
      await fetch('/save-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          userId: userData.id,
          role,
          content
        })
      });
    } catch (err) {
      console.error('Error saving message:', err);
    }
  }
}

/* -----------------------------------------------------------
   8) Init + Form + Chat
----------------------------------------------------------- */
window.addEventListener("load", async () => {
  try {
    /* Agent‑Init */
    console.log("🚀 Initializing D-ID Agent...");
    agentManager = await sdk.createAgentManager(agentId, {
      auth, 
      callbacks,
      streamOptions: { 
        compatibilityMode: "auto", 
        streamWarmup: true 
      }
    });

    await agentManager.connect();
    console.log("✅ Agent connected");

    // Setze Avatar-Informationen
    if (agentManager.agent) {
      document.querySelector("#previewName").innerText = agentManager.agent.preview_name || "Avatar";

      // Speichere idle video URL und starte es permanent
      if (agentManager.agent.presenter?.idle_video) {
        idleVideoUrl = agentManager.agent.presenter.idle_video;
        console.log("🎬 Idle video URL:", idleVideoUrl);

        // Starte idle video sofort als permanenten Hintergrund
        showIdleVideo();
      }

      // Setze Background als Fallback für Video-Container
      if (agentManager.agent.presenter?.source_url) {
        document.querySelector(".video-container").style.backgroundImage = `url(${agentManager.agent.presenter.source_url})`;
        document.querySelector(".video-container").style.backgroundSize = "cover";
        document.querySelector(".video-container").style.backgroundPosition = "center";
      }
    }

    // Aktiviere Submit Button wenn verbunden
    submitButton.disabled = false;

  } catch(error) {
    console.error("❌ Failed to initialize agent:", error);
    connectionLabel.innerText = "Verbindungsfehler";
    return;
  }

  /* Registrierung */
  form.addEventListener("submit", async e => {
    e.preventDefault();
    userData = {
      firstName: e.target.firstName.value.trim(),
      lastName: e.target.lastName.value.trim(),
      email: e.target.email.value.trim(),
      language: e.target.registrationLanguage.value.trim(),
      submitted: false
    };

    try {
      const response = await fetch("/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(userData)
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      if (response.ok && data.success) {
        form.style.display = "none";
        form.classList.add("hidden");

        const chatInterface = document.getElementById("chatInterface");
        chatInterface.classList.remove("hidden");
        chatInterface.style.display = "block";

        userData.submitted = true;
        userData.id = data.userId;

        const langSelect = document.getElementById('langSelect');
        if (userData.language) {
          langSelect.value = userData.language;
        }

        const messageHistory = document.getElementById('messageHistory');
        messageHistory.innerHTML = '';
        addMessageToHistory('System', userData.firstName + ' hat sich registriert');

        sendButton.disabled = false;

        // Nach User-Interaktion Audio aktivieren
        document.addEventListener('click', () => {
          videoElement.muted = false;
        }, { once: true });

        // Stelle sicher, dass idle video läuft
        if (idleVideoUrl) {
          showIdleVideo();
        }

        // Initial message
        fetch("https://lukasdemski.app.n8n.cloud/webhook/simpleshow-avatar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ 
            sessionId, 
            text: "User registered", 
            userData 
          })
        }).catch(err => console.error('Error sending initial message:', err));

        resetInactivityTimer();
      } else {
        console.error('Registration failed:', data.error);
        alert('Registrierung fehlgeschlagen: ' + (data.error || 'Unbekannter Fehler'));
      }
    } catch(error) {
      console.error('Error during registration:', error);
    }
  });

  /* Chat‑Enter */
  textArea.addEventListener("keypress", e => {
    if(e.key === "Enter") { 
      e.preventDefault(); 
      doSpeak(); 
    }
  });

  textArea.addEventListener("speech-input-complete", () => {
    doSpeak();
  });

  /* Mikrofon */
  micButton.addEventListener("click", () => toggleStartStop(textArea, micButton));
});

/* Send Button Event Listener */
document.getElementById("sendButton").addEventListener("click", doSpeak);

/* Text → Webhook */
function doSpeak() {
  const txt = textArea.value.trim();
  if(txt.length < 1) return;
  resetInactivityTimer();
  connectionLabel.innerText = "Warte…";
  fetch("https://lukasdemski.app.n8n.cloud/webhook/simpleshow-avatar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, text: txt, userData })
  }).catch(console.error);
  textArea.value = "";
  addMessageToHistory('User', txt); 
}

/* Reconnect */
reconnectButton?.addEventListener("click", async() => {
  connectionLabel.innerText = "Neu verbinden…";
  await agentManager.reconnect();
});

/* Debug Helper - Global verfügbar */
window.resetSpeakState = function() {
  console.log("🔧 Manually resetting speak state");
  speakEventCount = 0;
  isSpeaking = false;
  clearTimeout(currentSpeakTimeout);
  currentSpeakTimeout = null;
  connectionLabel.innerText = "Online";
  hideStreamVideo();
  if (idleVideoUrl) {
    showIdleVideo();
  }
};