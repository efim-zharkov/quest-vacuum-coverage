import './style.css';
import { App } from './app';
import { formatDate, formatDuration, loadHistory } from './session/store';
import { loadSettings, saveSettings, type Hand } from './settings';
import { isArSupported } from './xr/session';

/**
 * Entry point: the 2D landing page you see in Quest Browser before entering
 * mixed reality. Picks settings, checks WebXR support and starts the session.
 */
const params = new URLSearchParams(location.search);
const emulate = params.has('emulate');

const enterButton = document.querySelector<HTMLButtonElement>('#enter')!;
const statusText = document.querySelector<HTMLParagraphElement>('#status')!;
const buildText = document.querySelector<HTMLSpanElement>('#build')!;
const emulatorLink = document.querySelector<HTMLAnchorElement>('#emulator-link')!;
const historySection = document.querySelector<HTMLElement>('#history')!;

/** Fills the "Recent sessions" table from the stored history (newest first). */
function renderHistory(): void {
  const entries = loadHistory().slice(0, 10);
  historySection.hidden = entries.length === 0;
  const rows = entries.map((e) => {
    const tr = document.createElement('tr');
    const cells: [string, string?][] = [
      [formatDate(e.startedAt)],
      [`${Math.floor(e.percent)} %`, e.percent >= 95 ? 'done' : undefined],
      [formatDuration(e.durationSeconds)],
      [`${e.areaM2.toFixed(0)} m²`],
    ];
    for (const [text, cls] of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      tr.append(td);
    }
    return tr;
  });
  historySection.querySelector('tbody')!.replaceChildren(...rows);
}

async function boot(): Promise<void> {
  buildText.textContent = `v${__APP_VERSION__} · built ${__BUILD_TIME__}`;
  renderHistory();
  if (emulate) {
    emulatorLink.textContent = 'Leave the emulator';
    emulatorLink.href = location.pathname;
    statusText.textContent = 'Loading the Quest 3 emulator…';
    const { installEmulator } = await import('./xr/emulator');
    await installEmulator({
      room: params.get('room') ?? 'sunlit_living_room',
      devUI: params.get('devui') !== '0',
    });
  }

  const settings = loadSettings();
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="hand"]')) {
    radio.checked = radio.value === settings.vacuumHand;
    radio.addEventListener('change', () => {
      settings.vacuumHand = radio.value as Hand;
      saveSettings(settings);
    });
  }

  const app = new App(settings, { emulated: emulate }, () => {
    document.body.classList.remove('in-xr');
    enterButton.disabled = false;
    renderHistory();
  });
  (window as unknown as { __vc: App }).__vc = app; // console debugging + automated tests

  if (!(await isArSupported())) {
    enterButton.textContent = 'Mixed reality not available';
    statusText.textContent = 'Open this page in Meta Quest Browser on a Quest 3, or add ?emulate=1 to try it on a desktop.';
    return;
  }

  enterButton.disabled = false;
  enterButton.textContent = 'Enter mixed reality';
  statusText.textContent = emulate ? 'Emulator ready.' : '';

  const start = async () => {
    enterButton.disabled = true;
    statusText.textContent = '';
    try {
      await app.start();
      document.body.classList.add('in-xr');
    } catch (err) {
      console.error(err);
      statusText.textContent = `Could not start: ${err instanceof Error ? err.message : String(err)}`;
      enterButton.disabled = false;
    }
  };
  enterButton.addEventListener('click', start);

  // Tests can skip the click (only possible in the emulator; real browsers require a gesture).
  if (emulate && params.has('autostart')) void start();
}

void boot();
