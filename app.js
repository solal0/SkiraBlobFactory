const input = document.getElementById('file-input');
const btn = document.getElementById('upload-btn');
const genBtn = document.getElementById('gen-btn');
const settingsBtn = document.getElementById('settings-btn');
const downloadBtn = document.getElementById('download-btn');
const infoBtn = document.getElementById('info-btn');
const preview = document.getElementById('preview');

let currentFile = null;
let currentBlobUrl = null;
let currentBlobIsRemote = false; // new: track whether URL is remote
let bypassMax = false;
let bigFilesMode = false; // NEW: big files handling
let acceleratedUploads = false; // NEW: accelerate chunk uploads

// NEW: private file mode
let makePrivate = false;
let privatePassword = '';

btn.addEventListener('click', () => input.click());
input.addEventListener('change', handleFiles);
genBtn.addEventListener('click', generateLink);

function clearPreview() {
  if (currentBlobUrl && !currentBlobIsRemote) {
    // only revoke object URLs created locally
    URL.revokeObjectURL(currentBlobUrl);
  }
  currentBlobUrl = null;
  currentBlobIsRemote = false;
  currentFile = null;
  preview.innerHTML = '';
  // remove any generated link area
  const la = document.getElementById('generated-link');
  if (la) la.remove();
  const note = document.querySelector('.small');
  if (note) note.remove();
  preview.hidden = true;
  genBtn.disabled = true;
  genBtn.classList.add('btn-muted');
}

function showPreviewElement(el) {
  preview.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'preview-inner';
  // add file size label if available
  if (currentFile) {
    const sizeLabel = document.createElement('div');
    sizeLabel.className = 'file-size';
    sizeLabel.textContent = humanFileSize(currentFile.size);
    wrap.appendChild(sizeLabel);
  }
  wrap.appendChild(el);
  preview.appendChild(wrap);
  preview.hidden = false;
}

function showFallback(file) {
  const d = document.createElement('div');
  d.className = 'file-meta';
  d.textContent = `${file.name} — ${file.type || getExt(file.name)}`;
  showPreviewElement(d);
}

function getExt(name){
  const m = name.match(/\.([^.]+)$/);
  return m ? '.'+m[1] : '';
}

function handleFiles(e) {
  const file = (e.target.files && e.target.files[0]);
  if (!file) return;
  // revoke previous blob if any
  if (currentBlobUrl) {
    URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = null;
  }
  currentFile = file;
  // enable Generate Link button
  genBtn.disabled = false;
  genBtn.classList.remove('btn-muted');

  const type = file.type || '';
  const url = URL.createObjectURL(file);

  // images
  if (type.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = file.name;
    img.onload = () => { URL.revokeObjectURL(url); };
    showPreviewElement(img);
    return;
  }

  // video
  if (type.startsWith('video/')) {
    const video = document.createElement('video');
    video.controls = true;
    video.src = url;
    video.playsInline = true;
    video.preload = 'metadata';
    video.onloadeddata = () => { URL.revokeObjectURL(url); };
    showPreviewElement(video);
    return;
  }

  // audio
  if (type.startsWith('audio/')) {
    const wrapper = document.createElement('div');
    wrapper.style.width = '100%';
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'column';
    wrapper.style.alignItems = 'center';
    wrapper.style.gap = '10px';

    const a = document.createElement('audio');
    a.controls = true;
    a.src = url;
    a.onloadeddata = () => { URL.revokeObjectURL(url); };

    const meta = document.createElement('div');
    meta.className = 'file-meta';
    meta.textContent = file.name;

    wrapper.appendChild(a);
    wrapper.appendChild(meta);
    showPreviewElement(wrapper);
    return;
  }

  // pdf or other embeddable types
  if (type === 'application/pdf') {
    const iframe = document.createElement('iframe');
    iframe.src = url;
    iframe.onload = () => { /* keep object for user to view; avoid revoking until navigation changes */ };
    showPreviewElement(iframe);
    return;
  }

  // text files
  if (type.startsWith('text/') || /\.(md|json|csv|xml|log)$/i.test(file.name)) {
    const reader = new FileReader();
    reader.onload = () => {
      const txt = document.createElement('div');
      txt.className = 'text-box';
      txt.textContent = reader.result;
      showPreviewElement(txt);
    };
    reader.onerror = () => showFallback(file);
    reader.readAsText(file);
    return;
  }

  // try to display other binary as blob via iframe (images/videos already handled)
  const embeddable = [
    'application/xhtml+xml',
    'application/xml',
    'application/json'
  ];
  if (embeddable.includes(type)) {
    const reader = new FileReader();
    reader.onload = () => {
      const txt = document.createElement('div');
      txt.className = 'text-box';
      txt.textContent = reader.result;
      showPreviewElement(txt);
    };
    reader.readAsText(file);
    return;
  }

  // fallback: show name + extension
  showFallback(file);
}

/* new function to create blob URL or upload to websim and show remote link */
async function generateLink() {
  if (!currentFile) return;
  const max = 10 * 1024 * 1024; // 10 MB

  // If big-files mode requested and file is > max, do chunked uploads
  if (bigFilesMode && currentFile.size > max) {
    return uploadInChunks(currentFile, acceleratedUploads);
  }

  // If file is small and bypass is not set, we still upload to make it public.
  if (!bypassMax && currentFile.size > max) {
    const err = document.createElement('div');
    err.className = 'file-meta';
    err.textContent = `Error: file is larger than 10MB (${humanFileSize(currentFile.size)}). Consider enabling bypass blob size for slightly bigger file or big file handling for huge files through settings.`;
    showPreviewElement(err);
    return;
  }

  // revoke previous local blob if any
  if (currentBlobUrl && !currentBlobIsRemote) {
    URL.revokeObjectURL(currentBlobUrl);
  }
  currentBlobUrl = null;
  currentBlobIsRemote = false;

  // Attempt to upload the file to websim to get a public URL
  const areaId = 'generated-link';
  let area = document.getElementById(areaId);
  if (!area) {
    area = document.createElement('div');
    area.id = areaId;
    area.className = 'generated-link';
    preview.insertAdjacentElement('afterend', area);
  } else {
    area.innerHTML = '';
  }

  const status = document.createElement('div');
  status.className = 'file-meta';
  status.textContent = 'Preparing upload...';
  area.appendChild(status);

  try {
    // If private mode requested, read file as DataURL, obfuscate, upload blob of obfuscated text
    let uploadBlob;
    if (makePrivate) {
      status.textContent = 'Preparing encrypted upload...';
      const dataURL = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = () => rej(r.error);
        r.readAsDataURL(currentFile);
      });

      // split prefix and payload
      const parts = dataURL.split(',');
      const prefix = parts[0] + ','; // keep the prefix and comma
      const payload = parts[1] || '';
      // obfuscate: reverse payload and include prefix and password
      const pw = privatePassword || '';
      const reversed = payload.split('').reverse().join('');
      const compiled = btoa(pw + '::' + prefix + '::' + reversed);
      uploadBlob = new Blob([compiled], { type: 'text/plain' });
    } else {
      // not private: upload original file as-is
      uploadBlob = currentFile;
    }

    const remoteUrl = await websim.upload(uploadBlob);
    if (!remoteUrl) throw new Error('Upload failed');

    currentBlobUrl = remoteUrl;
    currentBlobIsRemote = true;

    // remove status and show link + copy
    area.innerHTML = '';
    const link = document.createElement('a');
    link.href = currentBlobUrl;
    link.textContent = `Open — ${currentFile.name}`;
    link.target = '_blank';
    link.rel = 'noopener';
    area.appendChild(link);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'copy-btn';
    copyBtn.title = 'Copy link';
    copyBtn.setAttribute('aria-label','Copy link');
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
    copyBtn.addEventListener('click', async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        await navigator.clipboard.writeText(currentBlobUrl);
        copyBtn.textContent = 'Copied';
        setTimeout(()=>{ copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`; }, 1500);
      } catch (err) {
        console.error('Copy failed', err);
      }
    });
    area.appendChild(copyBtn);

    // small note when bypass was used
    if (bypassMax) {
      const note = document.createElement('div');
      note.className = 'small';
      note.textContent = 'Upload attempted with bypass enabled.';
      area.insertAdjacentElement('afterend', note);
    }

  } catch (err) {
    console.error('Upload error', err);
    area.innerHTML = '';
    const errEl = document.createElement('div');
    errEl.className = 'file-meta';
    errEl.textContent = `Upload failed: ${err.message || 'unknown error'}`;
    area.appendChild(errEl);

    // fallback: create a local blob URL so the user can still open it locally
    try {
      // fallback: if private, create local blob from obfuscated content (same steps)
      if (makePrivate) {
        const dataURL = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = () => rej(r.error);
          r.readAsDataURL(currentFile);
        });
        const parts = dataURL.split(',');
        const prefix = parts[0] + ',';
        const payload = parts[1] || '';
        const pw = privatePassword || '';
        const reversed = payload.split('').reverse().join('');
        const compiled = btoa(pw + '::' + prefix + '::' + reversed);
        const blob = new Blob([compiled], { type: 'text/plain' });
        currentBlobUrl = URL.createObjectURL(blob);
        currentBlobIsRemote = false;
      } else {
        currentBlobUrl = URL.createObjectURL(currentFile);
        currentBlobIsRemote = false;
      }

      const link = document.createElement('a');
      link.href = currentBlobUrl;
      link.textContent = `Local blob — ${currentFile.name}`;
      link.target = '_blank';
      link.rel = 'noopener';
      area.appendChild(link);

      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-btn';
      copyBtn.title = 'Copy local link';
      copyBtn.setAttribute('aria-label','Copy local link');
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        try {
          await navigator.clipboard.writeText(currentBlobUrl);
          copyBtn.textContent = 'Copied';
          setTimeout(()=> copyBtn.textContent = 'Copy', 1500);
        } catch (err) {
          console.error('Copy failed', err);
        }
      });
      area.appendChild(copyBtn);
    } catch (ex) {
      console.error('Local blob fallback failed', ex);
    }
  }
}

// chunked upload: read slices, convert to base64 dataURL string, store temporarily in localStorage (then remove), upload each part and show links
async function uploadInChunks(file, acceleratedUploads) {
  const isAccelerated = typeof acceleratedUploads !== 'undefined' && acceleratedUploads === true;

  const sliceSize = isAccelerated ? 10 * 1024 * 1024 : 5 * 1024 * 1024;
  const concurrency = isAccelerated ? 10 : 1;

  if (isAccelerated) {
    console.log("🚀 Accelerated Uploads enabled!");
  } else {
    console.log("🐢 Normal Upload mode (1-by-1)");
  }
  const total = file.size;
  const parts = Math.ceil(total / sliceSize);
  const listAreaId = 'parts-list';
  // remove previous areas
  const prev = document.getElementById('generated-link');
  if (prev) prev.remove();
  let listArea = document.createElement('div');
  listArea.id = listAreaId;
  listArea.className = 'parts-list';
  preview.insertAdjacentElement('afterend', listArea);

  const headerRow = document.createElement('div');
  headerRow.className = 'part-row';
  headerRow.innerHTML = `<strong>Uploading in ${parts} parts</strong> <span id="overall-eta" style="margin-left:10px;color:var(--muted)">estimating...</span><div style="margin-left:auto;display:flex;gap:8px"><button class="copy-all-btn" id="copy-all-parts" disabled>Copy all</button><button class="copy-all-btn" id="golden-ticket-btn" disabled>Download golden ticket</button><button class="copy-all-btn" id="golden-link-btn" disabled>Copy golden link</button></div>`;
  listArea.appendChild(headerRow);

  // get direct references to the header buttons so we don't query the DOM repeatedly
  const copyAllBtn = headerRow.querySelector('#copy-all-parts');
  const goldenBtn = headerRow.querySelector('#golden-ticket-btn');
  const goldenLinkBtn = headerRow.querySelector('#golden-link-btn');

  // ensure buttons always operate on the ordered links array (may be populated later)
  copyAllBtn.addEventListener('click', async () => {
    const text = links.filter(Boolean).join('\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      copyAllBtn.textContent = 'Copied';
      setTimeout(()=> copyAllBtn.textContent = 'Copy all', 1500);
    } catch (e) {
      console.error('Copy all failed', e);
    }
  });

  goldenBtn.addEventListener('click', async () => {
    // fetch the header file
    let headerText = '';
    try {
      const resp = await fetch('https://solal0.github.io/web/files/test.txt');
      if (!resp.ok) throw new Error(`HTTP status   ${resp.status}`);
      headerText = await resp.text();
    } catch (err) {
      console.error('Failed to fetch header file', err);
      // You might choose to continue with just the links, or bail out
      // For now, we'll continue but headerText stays empty
    }

    const linksText = links.filter(Boolean).join('\n');
    if (!linksText && !headerText) return;  // nothing to produce

    // Build the full output:
    // If there is a header, then header + two newlines + links
    let output = '';
    if (headerText) {
      output += headerText.trim() + '\n\n';
    }

    // if private, add password line
    if (makePrivate && privatePassword) {
        output += `PASSWORD=${privatePassword}\n\n`;
    }

    output += linksText;

    try {
      const blob = new Blob([output], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${file.name}.golden_ticket.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      goldenBtn.textContent = 'Downloaded';
      setTimeout(() => goldenBtn.textContent = 'Download golden     ticket', 1500);
    } catch (e) {
      console.error('Golden ticket creation failed', e);
    }
  });

  // new: upload the golden ticket as a blob and copy resulting link
  goldenLinkBtn.addEventListener('click', async () => {
    // assemble header + optional password + links + NAME (only for this upload)
    let headerText = '';
    try {
      const resp = await fetch('https://solal0.github.io/web/files/test.txt');
      if (resp.ok) headerText = await resp.text();
    } catch (err) { /* ignore */ }
    const linksText = links.filter(Boolean).join('\n');
    if (!linksText && !headerText) return;
    let output = '';
    if (headerText) output += headerText.trim() + '\n\n';
    if (makePrivate && privatePassword) output += `PASSWORD=${privatePassword}\n\n`;
    // add NAME line for this uploaded golden ticket blob (placed under PASSWORD if present)
    output += `NAME=${file.name}\n\n`;
    output += linksText;
    try {
      const blob = new Blob([output], { type: 'text/plain' });
      const remote = await websim.upload(blob);
      const textToCopy = `https://skira-downloader.netlify.app/download/${remote}?silent`;
      if (!remote) throw new Error('upload failed');
      try { await navigator.clipboard.writeText(textToCopy); goldenLinkBtn.textContent = 'Copied'; }
      catch(e){ console.error('copy failed', e); goldenLinkBtn.textContent = 'Link ready'; }
      setTimeout(()=> goldenLinkBtn.textContent = 'Copy golden link', 1500);
    } catch (e) {
      console.error('golden link upload failed', e);
      goldenLinkBtn.textContent = 'Upload failed';
      setTimeout(()=> goldenLinkBtn.textContent = 'Copy golden link', 1500);
    }
  });

  // timing helpers for ETA/chronos
  let uploadStart = null;
  let firstPartTime = null;
  let completedCount = 0;
  let timerInterval = null;
  const overallEtaEl = headerRow.querySelector('#overall-eta');
  
  // Inside worker loop, skip delay if accelerated
  if (!isAccelerated) await new Promise(r => setTimeout(r, 300));
  // prepare rows for each part (preserve order)
  const rows = new Array(parts);
  for (let i=0;i<parts;i++) {
    const row = document.createElement('div');
    row.className = 'part-row';
    row.innerHTML = `Part ${i+1}/${parts} — queued <span class="part-chrono" data-idx="${i}" style="margin-left:8px;color:var(--muted)">00:00</span>`;
    listArea.appendChild(row);
    rows[i] = { el: row, index: i };
  }

  // worker to process next slice index
  let nextIndex = 0;
  const links = [];
  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= parts) return;
      const start = i * sliceSize;
      const end = Math.min(total, start + sliceSize);
      const slice = file.slice(start, end);
      const partKey = `part_${Date.now()}_${i}`;
      const rowObj = rows[i];
      const row = rowObj.el;
      // per-part chrono
      let partStart = null;
      let partElapsed = 0;
      let partTimer = null;
      function startPartChrono() {
        partStart = Date.now();
        const chronoEl = row.querySelector('.part-chrono');
        if (chronoEl) {
          partTimer = setInterval(() => {
            const s = Math.floor((Date.now() - partStart) / 1000);
            const mm = String(Math.floor(s/60)).padStart(2,'0');
            const ss = String(s%60).padStart(2,'0');
            chronoEl.textContent = `${mm}:${ss}`;
          }, 500);
        }
      }
      function stopPartChrono() {
        if (partTimer) clearInterval(partTimer);
        partElapsed = partStart ? (Date.now() - partStart) : 0;
        const chronoEl = row.querySelector('.part-chrono');
        if (chronoEl) {
          const s = Math.floor(partElapsed/1000);
          const mm = String(Math.floor(s/60)).padStart(2,'0');
          const ss = String(s%60).padStart(2,'0');
          chronoEl.textContent = `${mm}:${ss}`;
        }
      }
      try {
        // read as DataURL (base64)
        const dataURL = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = () => rej(r.error);
          r.readAsDataURL(slice);
        });

        try { localStorage.setItem(partKey, dataURL); } catch(e){}

        // Prepare content for upload
        let uploadText = dataURL; // default: raw dataURL string

        if (makePrivate) {
          // split prefix and payload; prefix includes the comma
          const parts = dataURL.split(',');
          const prefix = parts[0] + ',';
          const payload = parts[1] || '';
          const pw = privatePassword || '';
          const reversed = payload.split('').reverse().join('');
          // compile into a single base64 string: base64( pw + '::' + prefix + '::' + reversed )
          const compiled = btoa(pw + '::' + prefix + '::' + reversed);
          uploadText = compiled;
        }

        // create text blob for upload
        const textBlob = new Blob([uploadText], { type: 'text/plain' });


        // update UI
        row.textContent = `Part ${i+1}/${parts} — uploading...`;
        // add chrono span if missing (in case innerHTML replacement removed it)
        const chronoSpan = document.createElement('span');
        chronoSpan.className = 'part-chrono';
        chronoSpan.dataset.idx = i;
        chronoSpan.style.marginLeft = '8px';
        chronoSpan.style.color = 'var(--muted)';
        chronoSpan.textContent = '00:00';
        row.appendChild(chronoSpan);
        startPartChrono();
        // start global upload timer if this is the first actual upload
        if (!uploadStart) {
          uploadStart = Date.now();
          if (overallEtaEl) overallEtaEl.textContent = 'estimating...';
          timerInterval = setInterval(() => {
            // estimate using firstPartTime if available, otherwise show elapsed
            const elapsed = Date.now() - uploadStart;
            if (firstPartTime) {
              const avg = firstPartTime; // ms per part
              const remainingParts = Math.max(0, parts - completedCount);
              const estRemaining = Math.round(avg * remainingParts);
              overallEtaEl.textContent = `ETA ${formatMs(estRemaining)}`;
            } else {
              overallEtaEl.textContent = `elapsed ${formatMs(elapsed)}`;
            }
          }, 700);
        }

        const remoteUrl = await websim.upload(textBlob);
        if (!remoteUrl) throw new Error('upload failed');

        links[i] = remoteUrl; // keep at index to preserve order
        try { localStorage.removeItem(partKey); } catch(e){}

        // update row to show link + copy (preserve order visually by updating the existing row)
        // stop chrono and compute firstPartTime if applicable
        stopPartChrono();
        if (!firstPartTime) {
          firstPartTime = partElapsed || 0;
        }
        completedCount++;
        row.innerHTML = `<div style="overflow:hidden;flex:1"><a href="${remoteUrl}" target="_blank" rel="noopener" style="color:#1473e6; text-decoration:underline; word-break:break-all">Part ${i+1} — ${remoteUrl}</a></div>`;
        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy-btn';
        copyBtn.title = 'Copy link';
        copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
        copyBtn.addEventListener('click', async (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          try {
            await navigator.clipboard.writeText(remoteUrl);
            copyBtn.textContent = 'Copied';
            setTimeout(()=>{ copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`; }, 1200);
          } catch(e){ console.error(e); }
        });
        row.appendChild(copyBtn);
        /* ...existing code... */
      } catch (err) {
        stopPartChrono();
        console.error('part upload error', err);
        try { localStorage.removeItem(partKey); } catch(e){}
        // show failed state with retry button (persistent until success)
        row.innerHTML = `<div style="flex:1;color:var(--muted)">Part ${i+1} failed: ${err.message || 'error'}</div>`;
        const retryBtn = document.createElement('button');
        retryBtn.className = 'copy-btn';
        retryBtn.title = 'Retry upload';
        retryBtn.setAttribute('aria-label','Retry upload');
        retryBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 0-3.2 6.4"/><polyline points="22 12 22 6 16 6"/></svg>`;
        row.appendChild(retryBtn);
        // retry handler uses the same textBlob prepared earlier
        retryBtn.addEventListener('click', async (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          retryBtn.disabled = true;
          const prevHtml = retryBtn.innerHTML;
          retryBtn.textContent = 'Retrying...';
          // restart chrono for this part
          startPartChrono();
          try {
            const remoteUrl = await websim.upload(textBlob);
            if (!remoteUrl) throw new Error('upload failed');
            // success: mirror success branch behavior
            links[i] = remoteUrl;
            try { localStorage.removeItem(partKey); } catch(e){}
            stopPartChrono();
            if (!firstPartTime) firstPartTime = partElapsed || 0;
            completedCount++;
            row.innerHTML = `<div style="overflow:hidden;flex:1"><a href="${remoteUrl}" target="_blank" rel="noopener" style="color:#1473e6; text-decoration:underline; word-break:break-all">Part ${i+1} — ${remoteUrl}</a></div>`;
            const copyBtn2 = document.createElement('button');
            copyBtn2.className = 'copy-btn';
            copyBtn2.title = 'Copy link';
            copyBtn2.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
            copyBtn2.addEventListener('click', async (ev2) => {
              ev2.preventDefault(); ev2.stopPropagation();
              try {
                await navigator.clipboard.writeText(remoteUrl);
                copyBtn2.textContent = 'Copied';
                setTimeout(()=>{ copyBtn2.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`; }, 1200);
              } catch(e){ console.error(e); }
            });
            row.appendChild(copyBtn2);
            // enable header buttons if we have any uploaded links so far
            if (copyAllBtn) copyAllBtn.disabled = links.filter(Boolean).length === 0;
            if (goldenBtn) goldenBtn.disabled = links.filter(Boolean).length === 0;
          } catch (reErr) {
            console.error('retry failed', reErr);
            stopPartChrono();
            retryBtn.disabled = false;
            retryBtn.innerHTML = prevHtml;
          }
        });
      }
      // small throttle to avoid overwhelming UI when not accelerated
      if (!isAccelerated) await new Promise(r => setTimeout(r, 300));
    }
  }

  // start worker pool
  const workers = [];
  const poolSize = Math.max(1, Math.min(concurrency, parts));
  for (let w=0; w<poolSize; w++) workers.push(worker());
  await Promise.all(workers);

  // cleanup ETA timer
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  if (overallEtaEl) overallEtaEl.textContent = `Completed in ${formatMs(Date.now()-uploadStart || 0)}`;

  // final summary
  const summary = document.createElement('div');
  summary.className = 'file-meta';
  const completed = links.filter(Boolean).length;
  summary.textContent = `Completed ${completed}/${parts} parts.`;
  listArea.appendChild(summary);

  // also expose copy-all if not already
  const existingCopyAll = document.getElementById('copy-all-parts');
  if (existingCopyAll && links.length) {
    existingCopyAll.disabled = false;
    // keep button text consistent if enabled after uploads finish
    existingCopyAll.textContent = 'Copy all';
  }
  // ensure golden button is enabled visually when completed links exist
  const existingGolden = document.getElementById('golden-ticket-btn');
  if (existingGolden && links.filter(Boolean).length) {
    existingGolden.disabled = false;
    existingGolden.textContent = 'Download golden ticket';
  }
  if (goldenLinkBtn && links.filter(Boolean).length) {
    goldenLinkBtn.disabled = false;
    goldenLinkBtn.textContent = 'Copy golden link';
  }
}

/* helper to format milliseconds to mm:ss or h:mm:ss if needed */
function formatMs(ms){
  if (!ms || ms < 0) return '00:00';
  const s = Math.floor(ms/1000);
  const hours = Math.floor(s/3600);
  const mins = Math.floor((s%3600)/60);
  const secs = s%60;
  if (hours>0) return `${hours}:${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
  return `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
}

/* tiny helper to format bytes */
function humanFileSize(bytes) {
  const thresh = 1024;
  if (Math.abs(bytes) < thresh) return bytes + ' B';
  const units = ['KB','MB','GB','TB','PB','EB','ZB','YB'];
  let u = -1;
  do {
    bytes /= thresh;
    ++u;
  } while (Math.abs(bytes) >= thresh && u < units.length - 1);
  return bytes.toFixed(1)+' '+units[u];
}

// allow drag & drop onto the preview area or stage
const stage = document.querySelector('.stage');
['dragenter','dragover'].forEach(ev => {
  stage.addEventListener(ev, (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    stage.style.opacity = '0.97';
  });
});
['dragleave','drop'].forEach(ev => {
  stage.addEventListener(ev, (e) => {
    e.preventDefault();
    stage.style.opacity = '1';
  });
});
stage.addEventListener('drop', (e) => {
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) {
    input.files = e.dataTransfer.files;
    handleFiles({ target: input });
  }
});

/* Settings popup implementation */
settingsBtn.addEventListener('click', (e) => {
  // toggle popup
  let popup = document.getElementById('settings-popup');
  if (popup) {
    const ov = document.getElementById('popup-overlay');
    if (ov) ov.remove();
    popup.remove();
    return;
  }
  // create overlay
  const overlay = document.createElement('div');
  overlay.id = 'popup-overlay';
  overlay.className = 'popup-overlay';
  document.body.appendChild(overlay);

  popup = document.createElement('div');
  popup.id = 'settings-popup';
  popup.className = 'settings-popup';
  popup.setAttribute('role','dialog');
  popup.innerHTML = `
    <label class="settings-row">
      <input type="checkbox" id="bypass-checkbox" ${bypassMax? 'checked' : ''}>
      <span>bypass blob max size</span>
    </label>

    <label class="settings-row">
      <input type="checkbox" id="bigfiles-checkbox" ${bigFilesMode? 'checked' : ''}>
      <span>Big Files Handling</span>
    </label>

    <label class="settings-row">
      <input type="checkbox" id="accel-checkbox" ${acceleratedUploads? 'checked' : ''}>
      <span>Accelerated Uploads</span>
    </label>

    <label class="settings-row" id="private-row">
      <input type="checkbox" id="private-checkbox" ${makePrivate ? 'checked' : ''}>
      <span>Make file private</span>
    </label>

    <div id="password-row" style="display:${makePrivate ? 'block' : 'none'}; margin-left:18px; margin-top:8px;">
      <input type="password" id="private-password" placeholder="Enter password (required for private files)" 
             style="padding:8px;border-radius:6px;width:320px;background:#1e1e1e;color:#fff;border:1px solid #444;">
    </div>

    <style>
/* keep your original settings CSS here (no changes needed) */
body {
    background-color: #1a1a1a; /* dark bg for contrast */
    font-family: Arial, sans-serif;
  }

  .settings-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 8px 0;
    padding: 10px 14px;
    background: #2b2b2b;
    border-radius: 6px;
    cursor: pointer;
    transition: background 0.2s ease-in-out;
    color: #fff;
    font-size: 15px;
    font-weight: 500;
  }

  .settings-row:hover {
    background: #3a3a3a;
  }

  .settings-row input[type="checkbox"] {
    appearance: none;
    width: 18px;
    height: 18px;
    border: 2px solid #888;
    border-radius: 4px;
    background: #1a1a1a;
    cursor: pointer;
    position: relative;
    transition: all 0.2s ease;
  }

  .settings-row input[type="checkbox"]:checked {
    background: #4cafef;
    border-color: #4cafef;
  }

  .settings-row input[type="checkbox"]:checked::after {
    content: "✔";
    color: #fff;
    font-size: 12px;
    position: absolute;
    top: 0;
    left: 3px;
  }

  .settings-row span {
    user-select: none;
  }
</style>
  `;
  document.body.appendChild(popup);
  // close when clicking outside
  setTimeout(()=> {
    const onDoc = (ev) => {
      if (!popup.contains(ev.target) && ev.target !== settingsBtn) {
        popup.remove();
        const ov = document.getElementById('popup-overlay');
        if (ov) ov.remove();
        document.removeEventListener('pointerdown', onDoc);
      }
    };
    document.addEventListener('pointerdown', onDoc);
  }, 0);

  const cb = popup.querySelector('#bypass-checkbox');
  const bf = popup.querySelector('#bigfiles-checkbox');
  const acc = popup.querySelector('#accel-checkbox');

  const privCb = popup.querySelector('#private-checkbox');
  const pwInput = popup.querySelector('#private-password');
  const pwRow = popup.querySelector('#password-row');

  // mutual exclusivity: selecting one unchecks the other
  cb.addEventListener('change', (ev) => {
    bypassMax = ev.target.checked;
    if (bypassMax && bf.checked) {
      bf.checked = false;
      bigFilesMode = false;
    }
  });
  bf.addEventListener('change', (ev) => {
    bigFilesMode = ev.target.checked;
    if (bigFilesMode && cb.checked) {
      cb.checked = false;
      bypassMax = false;
    }
  });
  acc.addEventListener('change', (ev) => {
    acceleratedUploads = ev.target.checked;
    console.log('Accelerated Uploads:', acceleratedUploads);
  });

  // private handlers
  privCb.addEventListener('change', (ev) => {
    makePrivate = ev.target.checked;
    if (makePrivate) {
      pwRow.style.display = 'block';
    } else {
      pwRow.style.display = 'none';
      privatePassword = '';
      pwInput.value = '';
    }
  });

  pwInput.addEventListener('input', (ev) => {
    privatePassword = ev.target.value || '';
  });
});

/* new: Download Blob Compiler popup */
downloadBtn.addEventListener('click', (e) => {
  let popup = document.getElementById('download-popup');
  if (popup) {
    const ov = document.getElementById('popup-overlay');
    if (ov) ov.remove();
    popup.remove();
    return;
  }
  // overlay
  const overlay = document.createElement('div');
  overlay.id = 'popup-overlay';
  overlay.className = 'popup-overlay';
  document.body.appendChild(overlay);

  popup = document.createElement('div');
  popup.id = 'download-popup';
  popup.className = 'download-popup';
  popup.setAttribute('role','dialog');
  popup.innerHTML = `
    <div style="max-width:500px;padding:20px;border-radius:8px;background:var(--background-secondary,#1e1e1e);box-shadow:0 4px 12px rgba(0,0,0,0.2);font-family:system-ui,Segoe UI,Roboto,sans-serif;">
  <h2 style="margin:0 0 6px;font-size:20px;font-weight:700;color:var(--text-primary,#fff);">
    Blob Compiler Options
  </h2>
  <p style="margin:0 0 16px;font-size:14px;color:var(--muted,#aaa);">
    Official Windows, Android and Online tools are provided below.
  </p>
  <div style="display:flex;gap:12px;align-items:center;">
    <a id="direct-download" href="https://solal0.github.io/web/files/Skira's%20Blob%20Compiler.zip" target="_blank" rel="noopener"
       style="padding:10px 18px;border-radius:12px;background:linear-gradient(135deg,#2F65C0,#29A9E9);color:#fff;font-weight:600;font-size:14px;text-decoration:none;box-shadow:0 3px 8px rgba(0,0,0,0.25);transition:all .2s;">
      ⬇ Download for Windows ⊞ (.py)
    </a>
    <a id="android-download" href="https://solal0.github.io/web/files/Android/SkiraBlobCompiler.apk" target="_blank" rel="noopener"
       style="padding:10px 18px;border-radius:12px;background:linear-gradient(135deg,#6d8e00,#A5C736);color:#fff;font-weight:600;font-size:14px;text-decoration:none;box-shadow:0 3px 8px rgba(0,0,0,0.25);transition:all .2s;">
      ⬇ Download for Android 𖠌 (.apk)
    </a>
    </a>
    <a id="online-option" href="https://skira-downloader.netlify.app/" target="_blank" rel="noopener"
       style="padding:10px 18px;border-radius:12px;background:linear-gradient(135deg,#a0a0a0,#d3d3d3);color:#fff;font-weight:600;font-size:14px;text-decoration:none;box-shadow:0 3px 8px rgba(0,0,0,0.25);transition:all .2s;">
      Online Tool 🌐
    </a>
  </div>
</div>
  `;
  document.body.appendChild(popup);

  // close when clicking outside
  setTimeout(()=> {
    const onDoc = (ev) => {
      if (!popup.contains(ev.target) && ev.target !== downloadBtn) {
        popup.remove();
        const ov = document.getElementById('popup-overlay');
        if (ov) ov.remove();
        document.removeEventListener('pointerdown', onDoc);
      }
    };
    document.addEventListener('pointerdown', onDoc);
  }, 0);
});

/* Info popup implementation */
infoBtn.addEventListener('click', (e) => {
  let popup = document.getElementById('info-popup');
  if (popup) { 
    const ov = document.getElementById('popup-overlay');
    if (ov) ov.remove();
    popup.remove(); 
    return; 
  }
  // overlay
  const overlay = document.createElement('div');
  overlay.id = 'popup-overlay';
  overlay.className = 'popup-overlay';
  document.body.appendChild(overlay);

  popup = document.createElement('div');
  popup.id = 'info-popup';
  popup.className = 'info-popup';
  popup.setAttribute('role','dialog');
  // Use a single iframe that fills the popup to display the external READ ME page
  popup.innerHTML = `
    <iframe src="https://solal0.github.io/web/READ%20ME.html" 
            style="width:100%;height:100%;border:0;border-radius:8px;background:#fff;" 
            title="README"></iframe>
  `;
  document.body.appendChild(popup);

  // close when clicking outside
  setTimeout(()=> {
    const onDoc = (ev) => {
      if (!popup.contains(ev.target) && ev.target !== infoBtn) {
        popup.remove();
        const ov = document.getElementById('popup-overlay');
        if (ov) ov.remove();
        document.removeEventListener('pointerdown', onDoc);
      }
    };
    document.addEventListener('pointerdown', onDoc);
  }, 0);
});

// show Terms of Service popup on load
window.addEventListener('DOMContentLoaded', () => {
  // create overlay
  const overlay = document.createElement('div');
  overlay.id = 'terms-overlay';
  overlay.className = 'popup-overlay';
  document.body.appendChild(overlay);

  const popup = document.createElement('div');
  popup.className = 'terms-popup';
  popup.id = 'terms-popup';
  popup.setAttribute('role','dialog');
  popup.innerHTML = `
    <div class="terms-title">Terms of Service</div>
    <div class="terms-body" id="terms-body" tabindex="0">Last modified: August 02, 2025

By using this website you agree to these Terms of Service. If you do not agree, do not use the site.
When reading, understand that any mention of a owner is @CaptainSkira. Websim's owners are mentionned at the right time.

1. Overview
This service allows users to upload files and share them with others. Users may export a small metadata file also known as a "Golden Ticket" that contains the informations about the imported file. Using the tool provided by the site the user can locally convert a Golden Ticket back into the original file. The site provides an option to handle very large files; when enabled, large uploads are handled in parts to enable transfer and later reconstruction.

2. Eligibility & Accepting Responsibility
By uploading or sharing any file you understand that: anyone with the Golden Ticket of your file or a link to it can access your file. You represent and warrant that you are authorized to do so and You accept full responsibility — civil, criminal, or otherwise — for any content you upload or share through the service.

3. Prohibited Content
You must NOT upload, share, or attempt to distribute any content that:
- Violates copyright, trademark, or other intellectual property rights (e.g., pirated software, cracked games, movies, TV shows, or unauthorized copies).
- Contains child sexual abuse material (CSAM), sexual exploitation of minors, or sexual content involving minors.
- Contains non-consensual intimate images, revenge porn, or other sexually exploitative content.
- Promotes, praises, or facilitates terrorism, extremist violence, or organized violent crime.
- Contains or facilitates doxxing, the publication of highly sensitive personal data, or other invasions of privacy.
- Contains malware, ransomware, viruses, trojans, spyware, or any code or tools intended to damage, compromise, or unlawfully access systems or data.
- Is intended to defraud, harass, spam, scam, or otherwise harm individuals or organizations.
- Involves stolen data, illegally obtained materials, or contraband.
This list is illustrative, not exhaustive. If content is illegal or harmful in your jurisdiction, it is prohibited here.

4. Owner's Role & Disclaimer of Responsibility
- The site owner/operator does not endorse user content and is not responsible for the legality, accuracy, or safety of user-uploaded files.
- You agree that the owners of webim.com may remove or block access to any content that appears to violate these Terms or their Terms (https://websim.com/tos), or to cooperate with law enforcement and rights holders as required by law.
- The owner is not liable for user misuse of the service, and makes no representation or warranty about user content.

5. User Conduct & Technical Restrictions
- Do not attempt to overload, attack, or otherwise disrupt the service (for example through excessive parallel uploads, automated abuse, or denial-of-service techniques).
- Follow any posted instructions for handling very large files. If a feature requires enabling a special option to handle bigger files, use that feature only as intended.

6. Indemnification
You agree to indemnify, defend, and hold harmless the site owner and operators from any claims, damages, losses, liabilities, costs, or expenses arising from your uploads, sharing, or use of the service.

7. Limitation of Liability
To the fullest extent permitted by law, the site and its owner/operators are not liable for any indirect, incidental, consequential, or punitive damages arising out of your use of the service or user-uploaded content.

8. Changes to These Terms
The site may update these Terms at any time. Continued use after changes are posted constitutes acceptance of the revised Terms.

12. Miscellaneous
- These Terms are governed by the laws specified in the site's legal/contact page (or the owner's jurisdiction if none is specified).
- If any provision of these Terms is found invalid or unenforceable, the remaining provisions will remain in effect.

Contact
If you have questions about these Terms or anything else, contact the site owner through the discord. https://discord.gg/6kmscdE8Qt

By using the service you confirm you understand and agree to these rules and that you will not upload illegal or abusive content. Illegal activity is prohibited and will be acted upon.
    </div>
    <div class="terms-footer">
      <div class="terms-checkbox"><input type="checkbox" id="terms-agree"> <label for="terms-agree">By checking the box and pressing Continue I agree and will follow the Terms of Service above.</label></div>
      <div class="terms-actions">
        <button id="terms-continue" class="terms-continue" disabled>Continue</button>
      </div>
    </div>
  `;
  document.body.appendChild(popup);

  const chk = popup.querySelector('#terms-agree');
  const cont = popup.querySelector('#terms-continue');

  chk.addEventListener('change', () => {
    cont.disabled = !chk.checked;
  });
  cont.addEventListener('click', () => {
    popup.remove();
    const ov = document.getElementById('terms-overlay');
    if (ov) ov.remove();
  });

  // ensure keyboard access: space or enter toggles checkbox when focused label area
  popup.querySelector('.terms-body').focus();
});