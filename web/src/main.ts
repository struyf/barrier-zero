import './styles/studio.css';
import { StudioApp } from './studio/StudioApp';

declare global {
  interface Window {
    __BARRIER_ZERO_STUDIO__?: StudioApp;
  }
}

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app root container');
}

const studio = new StudioApp(root);
window.__BARRIER_ZERO_STUDIO__ = studio;
void studio.init();
