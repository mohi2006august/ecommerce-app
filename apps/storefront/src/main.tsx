import { createRoot } from 'react-dom/client';
import { App } from './App';
// Self-hosted fonts (bundled, no font service): Bricolage Grotesque for everything (its weight and
// width both move, which the headlines play with), Instrument Serif italic for the story lines.
import '@fontsource-variable/bricolage-grotesque/standard.css';
import '@fontsource/instrument-serif/400-italic.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
