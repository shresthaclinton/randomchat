// NSFW Detection. Loaded after Enter the Galli. Never reports on a load error.
(function () {
  const DEBUG = /[?&]nsfwtest=1/.test(location.search);
  const STRIKE_LIMIT = 3;
  const LOW_END = (navigator.hardwareConcurrency || 8) <= 4;
  const CHECK_INTERVAL = LOW_END ? 4000 : 2000;
  const PORN_THRESHOLD = 0.60;
  const HENTAI_THRESHOLD = 0.55;
  // Must match the TensorFlow.js version bundled inside nsfwjs.min.js (3.7.0).
  // Mixing versions caused frozen model output on the WebGL backend.
  const TF_SRC = "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@3.7.0/dist/tf.min.js";
  const NSFW_SRC = "https://cdn.jsdelivr.net/npm/nsfwjs@2.4.2/dist/nsfwjs.min.js";

  let model = null;
  let modelPromise = null;
  let loadAttempts = 0;
  let cpuMode = false;
  let localTimer = null;
  let remoteTimer = null;
  let localBusy = false;
  let remoteBusy = false;
  let localStrikes = 0;
  let remoteStrikes = 0;
  let remoteReported = false;
  let entered = false;
  let remoteStreamId = "";

  function log(msg, ...a) { console.log("%c[NSFW]", "color:#ff6b6b;font-weight:bold", msg, ...a); }
  function logError(msg, ...a) { console.error("[NSFW]", msg, ...a); }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[src="' + src + '"]');
      if (existing && existing.dataset.ready === "1") return resolve();
      if (existing) {
        // A load is already in flight: wait for it.
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("script failed " + src)), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => { script.dataset.ready = "1"; resolve(); };
      script.onerror = () => {
        script.remove(); // so the next attempt creates a fresh tag instead of waiting on a dead one
        reject(new Error("script failed " + src));
      };
      document.head.appendChild(script);
    });
  }

  function backoffMs() {
    return Math.min(60000, 1000 * Math.pow(2, Math.max(0, loadAttempts - 1)));
  }

  // Self-check: a black image and random noise must not produce identical output.
  async function modelResponds(m) {
    const a = document.createElement("canvas"); a.width = a.height = 224;
    const ax = a.getContext("2d"); ax.fillStyle = "#000"; ax.fillRect(0, 0, 224, 224);
    const b = document.createElement("canvas"); b.width = b.height = 224;
    const bx = b.getContext("2d");
    const d = bx.createImageData(224, 224);
    for (let i = 0; i < d.data.length; i += 4) {
      d.data[i] = Math.random() * 255;
      d.data[i + 1] = Math.random() * 255;
      d.data[i + 2] = Math.random() * 255;
      d.data[i + 3] = 255;
    }
    bx.putImageData(d, 0, 0);
    const pa = await m.classify(a, 5);
    const pb = await m.classify(b, 5);
    return pa.some(p => Math.abs(p.probability - prob(pb, p.className)) > 0.01);
  }

  function loadModel() {
    if (model) return Promise.resolve(model);
    if (modelPromise) return modelPromise;
    loadAttempts++;
    const wait = loadAttempts === 1 ? 0 : backoffMs();
    modelPromise = new Promise((resolve) => setTimeout(resolve, wait)).then(async () => {
      try {
        log("Loading libraries, attempt " + loadAttempts);
        await loadScript(TF_SRC);
        await loadScript(NSFW_SRC);
        if (typeof nsfwjs === "undefined") throw new Error("nsfwjs missing");
        const loaded = await nsfwjs.load("/models/nsfw/");
        const hasTf = typeof tf !== "undefined" && tf.getBackend;
        if (!(await modelResponds(loaded))) {
          if (!hasTf) throw new Error("model output frozen and tf not available");
          logError("Model output frozen on backend " + tf.getBackend() + ". Falling back to CPU.");
          await tf.setBackend("cpu");
          await tf.ready();
          if (!(await modelResponds(loaded))) throw new Error("model output frozen on CPU too");
          cpuMode = true;
        }
        log("Self-check passed. backend " + (hasTf ? tf.getBackend() : "unknown") + (cpuMode ? " (light mode)" : ""));
        model = loaded;
        loadAttempts = 0;
        return model;
      } catch (error) {
        logError("Model load failed. Chat continues. Detection stays off until retry.", error && error.message ? error.message : error);
        return null;
      } finally {
        modelPromise = null;
      }
    });
    return modelPromise;
  }

  function getLV() { return window.localVideo || document.getElementById("localVideo"); }
  function getRV() { return window.remoteVideo || document.getElementById("remoteVideo"); }

  // Separate canvases per side so local and remote checks can never overwrite each other's frames.
  const canvasCount = LOW_END ? 1 : 3;
  function makeCanvases() {
    return Array.from({ length: canvasCount }, () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 224;
      return canvas;
    });
  }
  const localCanvases = makeCanvases();
  const remoteCanvases = makeCanvases();

  function drawFit(video, canvas, sx, sy, sw, sh) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 224, 224);
    const scale = Math.min(224 / sw, 224 / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(video, sx, sy, sw, sh, (224 - dw) / 2, (224 - dh) / 2, dw, dh);
  }

  function sampleRegions(video, isLocal) {
    const canvases = isLocal ? localCanvases : remoteCanvases;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return [];
    const size = Math.min(vw, vh);
    drawFit(video, canvases[0], 0, 0, vw, vh);
    if (!LOW_END && !cpuMode) {
      drawFit(video, canvases[1], (vw - size) / 2, (vh - size) / 2, size, size);
      drawFit(video, canvases[2], 0, vh * 0.45, vw, vh * 0.55);
      return canvases;
    }
    return [canvases[0]];
  }

  function prob(preds, name) {
    const found = preds.find(item => item.className === name);
    return found ? found.probability : 0;
  }

  function round3(n) { return Math.round(n * 1000) / 1000; }

  function evidence(className, confidence, scores, strikes) {
    return {
      category: className,
      confidence: round3(confidence),
      scores: {
        Porn: round3(scores.Porn || 0),
        Hentai: round3(scores.Hentai || 0),
        Sexy: round3(scores.Sexy || 0)
      },
      strikes
    };
  }

  function resetRemoteProtection() {
    remoteReported = false;
    remoteStrikes = 0;
    const video = getRV();
    if (video) video.style.filter = "";
    const button = document.getElementById("nsfwUnblur");
    if (button) button.remove();
  }

  function watchRemoteStream() {
    const video = getRV();
    const id = video && video.srcObject ? video.srcObject.id : "";
    if (id !== remoteStreamId) {
      remoteStreamId = id;
      resetRemoteProtection();
    }
  }

  function showUnblur() {
    if (document.getElementById("nsfwUnblur")) return;
    const button = document.createElement("button");
    button.id = "nsfwUnblur";
    button.type = "button";
    button.textContent = "Show video";
    button.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:12;background:#111;color:#fff;border:0;border-radius:8px;padding:10px 14px;font-weight:700;";
    button.onclick = (event) => {
      event.stopPropagation();
      const video = getRV();
      if (video) video.style.filter = "";
      button.remove();
    };
    const video = getRV();
    const parent = video && video.parentElement;
    if (parent) {
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
      parent.appendChild(button);
    }
  }

  async function analyze(video, isLocal) {
    if (!entered || !model || document.hidden) return;
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    if (isLocal ? localBusy : remoteBusy) return;
    if (isLocal) localBusy = true; else remoteBusy = true;
    try {
      let maxPorn = 0, maxHentai = 0, maxSexy = 0;
      for (const canvas of sampleRegions(video, isLocal)) {
        const preds = await model.classify(canvas, 5);
        maxPorn = Math.max(maxPorn, prob(preds, "Porn"));
        maxHentai = Math.max(maxHentai, prob(preds, "Hentai"));
        maxSexy = Math.max(maxSexy, prob(preds, "Sexy"));
      }
      if (DEBUG) log(isLocal ? "LOCAL" : "REMOTE", "Porn:" + round3(maxPorn), "Hentai:" + round3(maxHentai), "Sexy:" + round3(maxSexy));
      const strong = maxPorn >= PORN_THRESHOLD || maxHentai >= HENTAI_THRESHOLD;
      const weak = !strong && maxPorn >= 0.35 && maxSexy >= 0.85;
      if (strong) {
        if (isLocal) localStrikes += 1; else remoteStrikes += 1;
      } else if (weak) {
        if (isLocal) localStrikes += 0.5; else remoteStrikes += 0.5;
      } else {
        if (isLocal) localStrikes = Math.max(0, localStrikes - 1);
        else remoteStrikes = Math.max(0, remoteStrikes - 1);
      }
      const scores = { Porn: maxPorn, Hentai: maxHentai, Sexy: maxSexy };
      const worstName = maxHentai > maxPorn ? "Hentai" : "Porn";
      const worstScore = Math.max(maxPorn, maxHentai);
      if (isLocal && localStrikes >= STRIKE_LIMIT) {
        reportLocal(evidence(worstName, worstScore, scores, Math.round(localStrikes)));
      } else if (!isLocal && remoteStrikes >= STRIKE_LIMIT && !remoteReported) {
        protectRemote(evidence(worstName, worstScore, scores, Math.round(remoteStrikes)));
      }
    } catch (error) {
      logError("analyze error, not reporting", error && error.message ? error.message : error);
    } finally {
      if (isLocal) localBusy = false; else remoteBusy = false;
    }
  }

  function showHold(text) {
    let screen = document.getElementById("nsfwBanScreen");
    if (!screen) {
      screen = document.createElement("div");
      screen.id = "nsfwBanScreen";
      screen.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:99999;display:none;align-items:center;justify-content:center;";
      const box = document.createElement("div");
      box.style.cssText = "background:#111;color:#fff;padding:40px;border-radius:16px;max-width:480px;text-align:center;margin:auto";
      const title = document.createElement("h1");
      title.style.color = "#ff4444";
      title.textContent = "ACCESS ON HOLD";
      const body = document.createElement("p");
      body.id = "nsfwHoldText";
      box.append(title, body);
      screen.appendChild(box);
      document.body.appendChild(screen);
    }
    const body = document.getElementById("nsfwHoldText");
    const fallback = "Access is on hold for 24 hours pending review. If this is a mistake, use the safety contact in the Community Guidelines.";
    if (body) body.textContent = typeof text === "string" && text ? text : (body.textContent || fallback);
    screen.style.display = "flex";
  }

  function reportLocal(payload) {
    stopLoops();
    const stream = window.localStream;
    if (stream) stream.getTracks().forEach(track => track.stop());
    window.localStream = null;
    const local = getLV();
    if (local) local.srcObject = null;
    const sock = window.socket;
    if (sock) {
      if (typeof sock.once === "function") {
        sock.once("moderation-warning", (message) => {
          if (typeof message === "string") showHold(message);
        });
      }
      sock.emit("nsfw-local-violation", payload);
    }
    showHold();
  }

  function protectRemote(payload) {
    remoteReported = true;
    const remote = getRV();
    if (remote) remote.style.filter = "blur(28px)";
    showUnblur();
    if (window.socket) window.socket.emit("nsfw-remote-report", payload);
    log("Remote report sent. Video blurred locally until you choose Show video.");
  }

  function stopLoops() {
    if (localTimer) clearInterval(localTimer);
    if (remoteTimer) clearInterval(remoteTimer);
    localTimer = remoteTimer = null;
    localStrikes = remoteStrikes = 0;
  }

  function startLoops() {
    if (!model || localTimer) return;
    const every = cpuMode ? 4000 : CHECK_INTERVAL;
    log((LOW_END || cpuMode) ? "Detection started (light mode)" : "Detection started");
    localTimer = setInterval(() => analyze(getLV(), true), every);
    remoteTimer = setInterval(() => {
      watchRemoteStream();
      analyze(getRV(), false);
    }, every);
  }

  function tryStart() {
    if (!entered || document.hidden) return;
    const local = getLV();
    if (!(local && local.srcObject)) return;
    loadModel().then(loaded => {
      if (loaded && entered && getLV() && getLV().srcObject) startLoops();
      else if (!loaded && entered) setTimeout(tryStart, backoffMs());
    });
  }

  function arm() {
    if (entered) return;
    entered = true;
    tryStart();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopLoops();
    else if (entered) tryStart();
  });
  window.addEventListener("galli-entered", arm);
  if (window.galliEntered) arm();
})();
