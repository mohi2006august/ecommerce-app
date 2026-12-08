import { createRoot } from 'react-dom/client';
import { App } from './App';
// Self-hosted fonts (bundled, no font service): Fraunces for headings and prices, Manrope for text.
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/manrope';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
