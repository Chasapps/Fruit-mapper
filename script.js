/* Wild Fruit Mapper (hardened)
   - Fixes: UUID fallback, storage quota handling, photo size guard,
     error toasts, dialog fallback, clearer geolocation errors.
*/

const LS_KEY = 'wild_fruit_trees_v1';
const STORAGE_SOFT_LIMIT = 4.5 * 1024 * 1024; // ~4.5MB to avoid hitting 5MB caps

// -------- Utilities --------
function uuid() {
  if (window.crypto?.randomUUID) return crypto.randomUUID();
  // RFC4122-ish fallback
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}
function bytesUsed() {
  try {
    // Rough but fast estimate: size of serialized trees value only.
    const v = localStorage.getItem(LS_KEY);
    return v ? new Blob([v]).size : 0;
  } catch { return 0; }
}

// Global error reporter so “not responding” becomes visible
window.addEventListener('error', e => toast('⚠️ ' + (e.error?.message || e.message)));
window.addEventListener('unhandledrejection', e => toast('⚠️ ' + (e.reason?.message || 'App error')));

// Emoji mapping
const FRUIT_EMOJI = {
  Apple:'🍎', Pear:'🍐', Plum:'🍑', Peach:'🍑', Apricot:'🍑',
  Orange:'🍊', Grapefruit:'🍊', Lemon:'🍋', Lime:'🍈',
  Mulberry:'🫐', Berry:'🫐', Fig:'🟣', Olive:'🫒', Loquat:'🍑',
  Cherry:'🍒', Banana:'🍌', Mango:'🥭', Guava:'🥭', Feijoa:'🥝',
  Persimmon:'🟠', Other:'🌱'
};

// --- Map bootstrap ---
const map = L.map('map', { zoomControl: true });
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);
// Sydney default while we try geolocate
map.setView([-33.8688, 151.2093], 12);

// In-memory store
let trees = loadTrees();
let markers = new Map(); // id -> marker

// Render any saved trees
trees.forEach(addOrUpdateMarker);

// --- UI elements ---
const locateBtn = document.getElementById('locateBtn');
const addBtn = document.getElementById('addBtn');
const exportBtn = document.getElementById('exportBtn');
const importInput = document.getElementById('importInput');
const statsBtn = document.getElementById('statsBtn');
const clearBtn = document.getElementById('clearBtn');

const dialogEl = document.getElementById('formDialog');
const form = document.getElementById('treeForm');
const formTitle = document.getElementById('formTitle');
const fruitSelect = document.getElementById('fruitSelect');
const fruitCustom = document.getElementById('fruitCustom');
const season = document.getElementById('season');
const ripeness = document.getElementById('ripeness');
const notes = document.getElementById('notes');
const lat = document.getElementById('lat');
const lng = document.getElementById('lng');
const photoInput = document.getElementById('photoInput');
const editingId = document.getElementById('editingId');

const popupTpl = document.getElementById('popupTpl');
const toastEl = document.getElementById('toast');

// --- Geolocation helpers ---
async function goToMyLocation(panOnly=false){
  if(!('geolocation' in navigator)) {
    toast('Geolocation not available');
    return null;
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(pos => {
      const { latitude, longitude, accuracy } = pos.coords;
      map.setView([latitude, longitude], Math.max(map.getZoom(), 16));
      if (!panOnly) toast(`📍 Located (±${Math.round(accuracy)} m)`);
      resolve({lat:latitude, lng:longitude, accuracy});
    }, err => {
      const hint = location.protocol !== 'https:' ? ' (tip: use HTTPS or localhost)' : '';
      toast('Location error: ' + err.message + hint);
      resolve(null);
    }, { enableHighAccuracy:true, timeout:10000, maximumAge:0 });
  });
}

// --- Storage ---
function loadTrees(){
  try { return JSON.parse(localStorage.getItem(LS_KEY)) ?? []; }
  catch { return []; }
}
function saveTrees(){
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(trees));
  } catch (e) {
    if (e.name === 'QuotaExceededError' || e.code === 22) {
      toast('Storage full. Remove photos or export & clear.');
    } else {
      toast('Save failed: ' + e.message);
    }
    throw e;
  }
}

// --- Marker management ---
function addOrUpdateMarker(tree){
  const emoji = FRUIT_EMOJI[tree.type] || '🌱';
  const icon = L.divIcon({
    className:'fruit-icon',
    html:`<div style="font-size:24px">${emoji}</div>`,
    iconSize:[24,24],
    iconAnchor:[12,12]
  });
  let marker = markers.get(tree.id);
  if (!marker){
    marker = L.marker([tree.lat, tree.lng], { icon }).addTo(map);
    markers.set(tree.id, marker);
  } else {
    marker.setLatLng([tree.lat, tree.lng]);
    marker.setIcon(icon);
  }
  marker.bindPopup(renderPopup(tree));
}

function removeMarker(id){
  const m = markers.get(id);
  if (m){ map.removeLayer(m); markers.delete(id); }
}

// --- Popup ---
function renderPopup(tree){
  const tplFrag = popupTpl.content.cloneNode(true);
  tplFrag.querySelector('.emoji').textContent = (FRUIT_EMOJI[tree.type] || '🌱') + ' ';
  tplFrag.querySelector('.name').textContent = `${tree.type}` + (tree.ripeness?` • ${tree.ripeness}`:'');
  tplFrag.querySelector('.coords').textContent = `${tree.lat.toFixed(6)}, ${tree.lng.toFixed(6)}`;
  const meta = [];
  if (tree.season) meta.push(tree.season);
  meta.push(new Date(tree.created).toLocaleString());
  tplFrag.querySelector('.meta').textContent = meta.join(' • ');
  tplFrag.querySelector('.notes').textContent = tree.notes || '';
  const photoWrap = tplFrag.querySelector('.photoWrap');
  if (tree.photoDataUrl){
    const img = document.createElement('img');
    img.src = tree.photoDataUrl;
    img.alt = 'Tree photo';
    photoWrap.appendChild(img);
  }
  const root = document.createElement('div');
  root.appendChild(tplFrag);
  root.querySelector('[data-action="edit"]').addEventListener('click', () => openEdit(tree.id));
  root.querySelector('[data-action="delete"]').addEventListener('click', () => delTree(tree.id));
  return root;
}

// --- Dialog helpers ---
const dialogSupported = typeof HTMLDialogElement !== 'undefined' && dialogEl instanceof HTMLDialogElement;
function showDialog() {
  if (dialogSupported) dialogEl.showModal();
  else { dialogEl.setAttribute('open',''); dialogEl.style.display='block'; }
}
function hideDialog() {
  if (dialogSupported) dialogEl.close();
  else { dialogEl.removeAttribute('open'); dialogEl.style.display='none'; }
}

async function openAdd(){
  form.reset();
  formTitle.textContent = 'Add Tree';
  editingId.value = '';
  // Pre-fill coords with current location if available
  const pos = await goToMyLocation(true);
  if (pos){ lat.value = pos.lat; lng.value = pos.lng; }
  fruitSelect.value = 'Other'; fruitCustom.value = '';
  showDialog();
}
function openEdit(id){
  const t = trees.find(x=>x.id===id);
  if (!t) return;
  formTitle.textContent = 'Edit Tree';
  editingId.value = t.id;
  fruitSelect.value = FRUIT_EMOJI[t.type] ? t.type : 'Other';
  fruitCustom.value = FRUIT_EMOJI[t.type] ? '' : t.type;
  season.value = t.season || '';
  ripeness.value = t.ripeness || '';
  notes.value = t.notes || '';
  lat.value = t.lat;
  lng.value = t.lng;
  showDialog();
}

// Compress image; reject if result would push us past soft limit
function fileToDataUrl(file, maxW=1200, maxH=1200, quality=0.7){
  return new Promise((resolve,reject)=>{
    if (!file) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(maxW/img.width, maxH/img.height, 1);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width*scale);
        canvas.height = Math.round(img.height*scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const addedSize = new Blob([dataUrl]).size;
        if (bytesUsed() + addedSize > STORAGE_SOFT_LIMIT) {
          return reject(new Error('Photo too large for storage quota'));
        }
        resolve(dataUrl);
      };
      img.onerror = () => reject(new Error('Invalid image'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('Could not read photo'));
    reader.readAsDataURL(file);
  });
}

// --- CRUD ---
async function submitForm(e){
  e?.preventDefault();
  const id = editingId.value || uuid();
  const type = fruitSelect.value === 'Other' ? (fruitCustom.value.trim() || 'Other') : fruitSelect.value;
  const entry = {
    id,
    type,
    season: season.value || '',
    ripeness: ripeness.value || '',
    notes: notes.value.trim(),
    lat: Number(lat.value),
    lng: Number(lng.value),
    created: editingId.value ? (trees.find(t=>t.id===id)?.created || Date.now()) : Date.now(),
    photoDataUrl: undefined
  };
  // Optional photo
  const file = photoInput.files?.[0];
  if (file) {
    try { entry.photoDataUrl = await fileToDataUrl(file); }
    catch (err) { toast('📸 Skipped photo: ' + err.message); entry.photoDataUrl = (trees.find(t=>t.id===id)||{}).photoDataUrl || null; }
  } else if (editingId.value){
    // preserve existing photo on edit if not changed
    entry.photoDataUrl = (trees.find(t=>t.id===id)||{}).photoDataUrl || null;
  } else {
    entry.photoDataUrl = null;
  }

  const idx = trees.findIndex(t=>t.id===id);
  if (idx>=0) trees[idx] = entry; else trees.push(entry);

  try {
    saveTrees();
    addOrUpdateMarker(entry);
    hideDialog();
    toast('Saved ✅');
  } catch {
    // rolled back storage but keep in-memory consistent with storage
    trees = loadTrees();
  }
}

function delTree(id){
  if (!confirm('Delete this entry?')) return;
  trees = trees.filter(t=>t.id!==id);
  try {
    saveTrees();
    removeMarker(id);
    toast('Deleted');
  } catch {
    // if save failed, reload from storage to stay consistent
    trees = loadTrees();
  }
}

// --- Export/Import ---
function exportGeoJSON(){
  const fc = {
    type:'FeatureCollection',
    features: trees.map(t => ({
      type:'Feature',
      id:t.id,
      properties:{
        type:t.type, season:t.season, ripeness:t.ripeness,
        notes:t.notes, created:t.created, photo:t.photoDataUrl||null
      },
      geometry:{ type:'Point', coordinates:[t.lng, t.lat] }
    }))
  };
  const blob = new Blob([JSON.stringify(fc,null,2)], {type:'application/geo+json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const stamp = new Date().toISOString().replace(/[:.]/g,'-');
  a.download = `wild-fruit-${stamp}.geojson`;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 5000);
}

function importGeoJSONFile(file){
  const reader = new FileReader();
  reader.onload = () => {
    try{
      const fc = JSON.parse(reader.result);
      if (fc.type !== 'FeatureCollection') throw new Error('Not a FeatureCollection');
      const imported = [];
      for (const f of fc.features || []){
        if (f.geometry?.type !== 'Point') continue;
        const [lngVal, latVal] = f.geometry.coordinates || [];
        const props = f.properties || {};
        const entry = {
          id: f.id || uuid(),
          type: props.type || 'Other',
          season: props.season || '',
          ripeness: props.ripeness || '',
          notes: props.notes || '',
          lat: Number(latVal),
          lng: Number(lngVal),
          created: Number(props.created) || Date.now(),
          photoDataUrl: props.photo || null
        };
        const idx = trees.findIndex(t=>t.id===entry.id);
        if (idx>=0) trees[idx] = entry; else trees.push(entry);
        imported.push(entry);
      }
      saveTrees();
      imported.forEach(addOrUpdateMarker);
      toast(`Imported ${imported.length} point(s)`);
    }catch(err){
      toast('Import failed: ' + err.message);
    }
  };
  reader.readAsText(file);
}

// --- Stats ---
function showStats(){
  const byType = trees.reduce((acc,t)=>{ acc[t.type]=(acc[t.type]||0)+1; return acc; },{});
  const total = trees.length;
  const kinds = Object.entries(byType).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k}: ${v}`).join('\n');
  alert(`Total trees: ${total}\n\nBy type:\n${kinds||'(none)'}`);
}

// --- Toast ---
let toastTimer;
function toast(msg){
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>el.classList.remove('show'), 2500);
}

// --- Wire up ---
locateBtn.addEventListener('click', ()=>goToMyLocation());
addBtn.addEventListener('click', openAdd);
exportBtn.addEventListener('click', exportGeoJSON);
importInput.addEventListener('change', e => {
  const file = e.target.files?.[0];
  if (file) importGeoJSONFile(file);
  e.target.value = '';
});
statsBtn.addEventListener('click', showStats);
clearBtn.addEventListener('click', () => {
  if (!confirm('Clear ALL saved entries?')) return;
  trees = []; 
  try { saveTrees(); } catch {}
  markers.forEach((m)=>map.removeLayer(m)); 
  markers.clear();
  toast('Cleared all');
});

form.addEventListener('submit', submitForm);
document.getElementById('cancelBtn').addEventListener('click', hideDialog);

// Center on location initially (non-blocking)
goToMyLocation(true);
