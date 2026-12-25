'use strict';

(() => {
  const byId = id => document.getElementById('creativeVoice' + id);
  const dialog = byId('');
  if (!dialog) return;
  const api = '/api/voice/creative/';
  const prompt = document.getElementById('prompt');
  const player = byId('Player');
  const download = byId('Download');
  const status = message => { byId('Status').textContent = message; };
  let activeRead, readAudio, readUrl, readVersion = 0;
  function stopRead() {
    readVersion++;
    if (readAudio) { readAudio.pause(); readAudio.removeAttribute("src"); }
    if (readUrl) URL.revokeObjectURL(readUrl);
    if (activeRead) { activeRead.removeAttribute("aria-pressed"); activeRead.title = "Bacakan"; activeRead.setAttribute("aria-label","Bacakan"); }
    activeRead = readAudio = readUrl = null;
  }
  let user, authVersion = 0, view = 0, availability, audioUrl, recorder, stream, recording, timer, busy = false;

  function stopRecording() {
    clearTimeout(timer);
    if (recorder?.state === 'recording') recorder.stop();
  }

  function stopCapture() {
    stopRecording();
    stream?.getTracks().forEach(track => track.stop());
    recorder = stream = null;
  }

  function discardAudio() {
    player.pause();
    player.removeAttribute('src');
    player.hidden = download.hidden = true;
    download.removeAttribute('href');
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }

  function reset() {
    view++;
    stopCapture();
    discardAudio();
    recording = null;
    busy = false;
    byId('Text').value = '';
    byId('Start').disabled = byId('Make').disabled = false;
    byId('Stop').disabled = byId('Transcribe').disabled = true;
    status('');
  }

  function open(kind, text = '') {
    if (!availability?.[kind] || dialog.open) return;
    reset();
    const speech = kind === 'speech';
    byId('Title').textContent = speech ? 'Bacakan jawaban' : 'Dikte ke chat';
    byId('Speech').hidden = !speech;
    byId('Record').hidden = speech;
    byId('Disclosure').textContent = speech
      ? 'Teks ini dikirim ke OpenAI untuk dibuat menjadi suara AI. '
      : 'Rekam hingga 59 detik. Audio dikirim ke OpenAI saat kamu memilih Transkripsikan. ';
    byId('Text').value = text.slice(0,800);
    dialog.showModal();
    if (speech && text.length > 800) status('800 karakter pertama dipilih. Kamu bisa mengedit teks sebelum membuat audio.');
  }

  async function setUser(next) {
    if ((next ?? null) === user) return;
    user = next ?? null;
    const auth = ++authVersion;
    stopRead();
    if (dialog.open) dialog.close();
    reset();
    availability = null;
    delete document.body.dataset.creativeSpeech;
    byId('Dictate').hidden = true;
    if (!user) return;
    try {
      const response = await fetch(api + 'status', {cache:'no-store'});
      if (!response.ok) return;
      const value = await response.json();
      if (auth !== authVersion) return;
      availability = value;
      document.body.dataset.creativeSpeech = String(value.speech === true);
      byId('Dictate').hidden = !(value.transcribe === true && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    } catch {
      // Preserve the usual composer during a Voice availability failure.
    }
  }

  async function post(kind, body, type) {
    const response = await fetch(api + kind,{
      method:'POST',headers:{'Content-Type':type,'X-BOR-Voice-Request':crypto.randomUUID()},body,
    });
    if (response.status === 409) throw new Error('Kredit atau kuota suara tidak tersedia.');
    if (response.status === 401) throw new Error('Sesi akun sudah berakhir.');
    if (!response.ok) throw new Error('Permintaan suara tidak dapat diselesaikan. Periksa status sebelum mengulang.');
    return response;
  }

  byId('Close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', reset);
  byId('Dictate').addEventListener('click', () => {
    document.getElementById('attachmentMenu').open = false;
    open('transcribe');
    if (dialog.open) byId('Start').click();
  });
  byId('Make').addEventListener('click', async () => {
    const text = byId('Text').value.trim();
    if (!text || busy) return;
    const current = view;
    discardAudio();
    busy = byId('Make').disabled = true;
    status('Membuat audio…');
    try {
      const response = await post('speech',JSON.stringify({text,voice:byId('Style').value}),'application/json');
      const audio = await response.blob();
      if (current !== view || !dialog.open) return;
      audioUrl = URL.createObjectURL(audio);
      player.src = download.href = audioUrl;
      player.hidden = download.hidden = false;
      status('Audio AI siap diputar.');
    } catch (error) {
      if (current === view) status(error.message);
    } finally {
      if (current === view) busy = byId('Make').disabled = false;
    }
  });

  byId('Start').addEventListener('click', async () => {
    const current = view;
    recording = null;
    byId('Transcribe').disabled = byId('Start').disabled = true;
    try {
      const mic = await navigator.mediaDevices.getUserMedia({audio:true});
      if (current !== view || !dialog.open) {
        mic.getTracks().forEach(track => track.stop());
        return;
      }
      stream = mic;
      const capture = new MediaRecorder(stream);
      recorder = capture;
      const parts = [];
      capture.addEventListener('dataavailable', event => { if (event.data.size) parts.push(event.data); });
      capture.addEventListener('error', () => {
        if (current !== view) return;
        stopCapture();
        status('Perekaman gagal.');
      }, {once:true});
      capture.addEventListener('stop', () => {
        if (current !== view) return;
        stopCapture();
        if (parts.length) recording = new Blob(parts,{type:capture.mimeType});
        byId('Start').disabled = false;
        byId('Stop').disabled = true;
        byId('Transcribe').disabled = !recording;
        status(recording ? 'Rekaman siap ditranskripsikan.' : 'Rekaman kosong.');
      }, {once:true});
      capture.start(250);
      byId('Stop').disabled = false;
      status('Sedang merekam…');
      timer = setTimeout(stopRecording,59000);
    } catch {
      if (current !== view) return;
      stopCapture();
      byId('Start').disabled = false;
      status('Mikrofon tidak dapat digunakan.');
    }
  });

  byId('Stop').addEventListener('click', stopRecording);

  async function encodeWav(source) {
    const context = new AudioContext();
    try {
      const decoded = await context.decodeAudioData(await source.arrayBuffer());
      const sampleRate = 24000;
      const length = Math.min(sampleRate*60,Math.floor(decoded.duration*sampleRate));
      if (!length) throw new Error('Rekaman kosong.');
      const render = new OfflineAudioContext(1,length,sampleRate);
      const input = render.createBufferSource();
      input.buffer = decoded;
      input.connect(render.destination);
      input.start();
      const samples = (await render.startRendering()).getChannelData(0);
      const wav = new DataView(new ArrayBuffer(44 + samples.length*2));
      const word = (offset, value) => { for (let i=0;i<value.length;i++) wav.setUint8(offset+i,value.charCodeAt(i)); };
      word(0,'RIFF'); wav.setUint32(4,wav.byteLength-8,true); word(8,'WAVE'); word(12,'fmt ');
      wav.setUint32(16,16,true); wav.setUint16(20,1,true); wav.setUint16(22,1,true);
      wav.setUint32(24,sampleRate,true); wav.setUint32(28,sampleRate*2,true);
      wav.setUint16(32,2,true); wav.setUint16(34,16,true); word(36,'data'); wav.setUint32(40,wav.byteLength-44,true);
      for (let i=0;i<samples.length;i++) wav.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,samples[i]))*32767),true);
      return wav.buffer;
    } finally {
      await context.close();
    }
  }

  byId('Transcribe').addEventListener('click', async () => {
    if (!recording || busy) return;
    const current = view;
    const source = recording;
    busy = byId('Start').disabled = byId('Transcribe').disabled = true;
    status('Mentranskripsikan…');
    try {
      const wav = await encodeWav(source);
      if (current !== view || !dialog.open) return;
      const response = await post('transcribe',wav,'audio/wav');
      const {text} = await response.json();
      if (current !== view || !dialog.open) return;
      if (!text?.trim()) {
        status('Tidak ada ucapan yang terdeteksi.');
        return;
      }
      const start = prompt.selectionStart;
      const end = prompt.selectionEnd;
      const room = prompt.maxLength - (prompt.value.length - (end-start));
      if (room < text.length) throw new Error('Kolom chat tidak cukup untuk transkripsi ini.');
      prompt.setRangeText(text,start,end,'end');
      prompt.dispatchEvent(new Event('input',{bubbles:true}));
      dialog.close();
      prompt.focus();
    } catch (error) {
      if (current === view) status(error.message);
    } finally {
      if (current === view) {
        recording = null;
        busy = byId('Start').disabled = false;
      }
    }
  });

  async function read(text, button) {
    if (!availability?.speech || !button || !text.trim()) return;
    if (activeRead === button) { stopRead(); return; }
    stopRead();
    if (text.length > 800) { open('speech', text); return; }
    const current = readVersion;
    activeRead = button;
    button.setAttribute('aria-pressed','true');
    button.title = 'Hentikan bacaan';
    button.setAttribute('aria-label','Hentikan bacaan');
    try {
      const response = await post('speech',JSON.stringify({text,voice:byId('Style').value}),'application/json');
      const blob = await response.blob();
      if (current !== readVersion) return;
      readUrl = URL.createObjectURL(blob);
      readAudio = new Audio(readUrl);
      readAudio.addEventListener('ended', () => { if (current === readVersion) stopRead(); }, {once:true});
      await readAudio.play();
    } catch (error) {
      if (current !== readVersion) return;
      stopRead();
      open('speech',text);
      if (dialog.open) status(error.message);
    }
  }
  window.BORCreativeVoice = {setUser, read};
})();
