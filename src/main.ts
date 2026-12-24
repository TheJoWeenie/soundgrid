import './styles/main.css';
import markup from './markup.html?raw';
import { loadTypeBeatPacks } from './data/packs';
import { bootDaw } from './daw/runtime.js';

async function main() {
  const root = document.getElementById('app');
  if (!root) throw new Error('Missing #app');
  root.innerHTML = markup;
  const packs = await loadTypeBeatPacks();
  if (packs.length !== 14) {
    console.warn('Expected 14 type beat packs, got', packs.length);
  }
  bootDaw(packs);
}

main().catch((err) => {
  console.error(err);
  const root = document.getElementById('app');
  if (root) root.textContent = 'SoundGrid failed to boot. Check the console.';
});
