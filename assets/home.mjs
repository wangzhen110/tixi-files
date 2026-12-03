import {fetchArchive, normalizeCatalog} from './archive.mjs';

const cards = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      target.classList.add('in');
      observer.unobserve(target);
    }
  },{threshold:.12});
  cards.forEach(card => observer.observe(card));
} else cards.forEach(card => card.classList.add('in'));

async function showArchiveStats() {
  const {response,body} = await fetchArchive('catalog.json',{cache:'no-cache'});
  if (!response.ok) return;
  const {items} = normalizeCatalog(JSON.parse(body));
  const folders = items.filter(item => item.t==='d');
  const depth = folders.reduce((max,item)=>Math.max(max,item.p.split('/').length-1),0);
  document.getElementById('archiveFiles').textContent = String(items.length-folders.length);
  document.getElementById('archiveFolders').textContent = String(folders.length);
  document.getElementById('archiveDepth').textContent = depth+' 级';
}
showArchiveStats().catch(()=>{});
