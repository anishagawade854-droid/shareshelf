const $ = s => document.querySelector(s);
const CATEGORIES = ['Books', 'Clothes', 'Electronics', 'Furniture', 'Kitchen', 'Toys', 'Other'];
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  clear: () => { try { localStorage.clear(); } catch {} }
};
let requestItemId;

// Build elements with textContent so user input is never run as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

async function api(url, method = 'GET', body) {
  const res = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (store.get('token') || '') },
    body: body && JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({ error: 'Something went wrong.' }));
  if (res.status === 401 && url !== '/login') { store.clear(); updateNav(); location.hash = 'account'; }
  if (!res.ok) throw new Error(data.error);
  return data;
}

const notify = msg => { $('#notice').textContent = msg; };
const priceTag = p => el('span', { className: p ? 'tag' : 'tag free', textContent: p ? '₹' + p : 'Free' });

async function loadItems() {
  const items = await api('/items?' + new URLSearchParams(new FormData($('#filters'))));
  const s = await api('/stats');
  $('#stats').textContent = `${s.available} available · ${s.free} free · ${s.reused} given a second home`;
  $('#items').replaceChildren(...items.map(i => el('article', { className: 'card' },
    i.image ? el('img', { src: i.image, alt: i.title }) : el('div', { className: 'placeholder', textContent: i.category }),
    el('h3', { textContent: i.title }),
    priceTag(i.price),
    el('p', { textContent: i.description }),
    el('p', { className: 'muted', textContent: `${i.location} · posted by ${i.owner}` }),
    i.mine ? el('span', { className: 'muted', textContent: 'Your listing' })
           : el('button', { textContent: 'Request item', onclick: () => openRequest(i) })
  )));
  if (!items.length) $('#items').append(el('p', { textContent: 'No items match yet.' }));
}

function openRequest(item) {
  if (!store.get('token')) { location.hash = 'account'; return notify('Log in to request an item.'); }
  requestItemId = item.id;
  $('#requestTitle').textContent = 'Request: ' + item.title;
  $('#requestForm').reset();
  $('#requestDialog').showModal();
}

async function loadDashboard() {
  const d = await api('/dashboard');
  const fill = (id, rows) => $(id).replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: 'Nothing here yet.' })]));
  const act = (id, action) => async () => { await api(`/requests/${id}/${action}`, 'POST'); loadDashboard(); };
  const contact = r => r.email ? ` · contact: ${r.email}` : '';
  fill('#incoming', d.incoming.map(r => el('div', { className: 'card row' },
    el('div', {}, el('strong', { textContent: `${r.name} wants "${r.title}"` }),
      el('div', { textContent: r.message }),
      el('div', { className: 'muted', textContent: r.status + contact(r) })),
    r.status === 'pending' && el('div', {},
      el('button', { textContent: 'Accept', onclick: act(r.id, 'accept') }), ' ',
      el('button', { textContent: 'Decline', className: 'secondary', onclick: act(r.id, 'decline') })))));
  fill('#outgoing', d.outgoing.map(r => el('div', { className: 'card row' },
    el('strong', { textContent: `"${r.title}" from ${r.name}` }),
    el('span', { textContent: r.status + contact(r) }))));
  fill('#listings', d.listings.map(i => el('div', { className: 'card row' },
    el('strong', { textContent: i.title }), priceTag(i.price),
    el('span', { textContent: i.status }),
    el('button', { textContent: 'Delete', className: 'secondary', onclick: async () => {
      if (confirm('Delete this listing?')) { await api('/items/' + i.id, 'DELETE'); loadDashboard(); }
    } }))));
}

function updateNav() {
  $('#accountLink').textContent = store.get('token') ? `Log out (${store.get('name')})` : 'Log in';
}

function route() {
  let page = location.hash.slice(1) || 'browse';
  if (!['browse', 'post', 'dashboard', 'account'].includes(page)) page = 'browse';
  if (['post', 'dashboard'].includes(page) && !store.get('token')) { notify('Please log in first.'); page = 'account'; }
  document.querySelectorAll('section').forEach(s => s.classList.toggle('active', s.id === page));
  if (page === 'browse') loadItems().catch(e => notify(e.message));
  if (page === 'dashboard') loadDashboard().catch(e => notify(e.message));
}

// Shrink photos in the browser before upload.
async function readPhoto(file) {
  if (!file || !file.size) return null;
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 600 / img.width);
  const canvas = el('canvas', { width: img.width * scale, height: img.height * scale });
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

function onSubmit(selector, handler) {
  $(selector).addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target;
    notify('');
    try { await handler(Object.fromEntries(new FormData(form)), form); }
    catch (err) { notify(err.message); }
  });
}

async function signIn(url, data, form) {
  const res = await api(url, 'POST', data);
  store.set('token', res.token); store.set('name', res.name);
  form.reset(); updateNav(); location.hash = 'browse';
}
onSubmit('#loginForm', (d, f) => signIn('/login', d, f));
onSubmit('#registerForm', (d, f) => signIn('/register', d, f));
onSubmit('#postForm', async (d, f) => {
  d.image = await readPhoto(d.photo); delete d.photo;
  await api('/items', 'POST', d);
  f.reset(); location.hash = 'browse'; notify('Your item is posted.');
});

$('#requestForm').addEventListener('submit', async e => {
  if (e.submitter.value !== 'send') return;
  try {
    await api(`/items/${requestItemId}/requests`, 'POST', { message: e.target.message.value });
    notify('Request sent. Track it in My dashboard.');
  } catch (err) { notify(err.message); }
});
$('#accountLink').addEventListener('click', e => {
  if (!store.get('token')) return;
  e.preventDefault(); store.clear(); updateNav(); location.hash = 'browse'; route(); notify('Logged out.');
});
$('#filters').addEventListener('input', () => loadItems().catch(e => notify(e.message)));
$('#filters').addEventListener('submit', e => e.preventDefault());

for (const select of document.querySelectorAll('select[name=category]'))
  select.append(...CATEGORIES.map(c => el('option', { textContent: c, value: c })));
window.addEventListener('hashchange', route);
updateNav();
route();
document.querySelector('header').addEventListener('click', e => { if (e.target.closest('a') && e.target.id !== 'accountLink') notify(''); });
