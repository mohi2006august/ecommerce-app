import { createRoot } from 'react-dom/client';
import { App } from './App';
// Self-hosted fonts (bundled, no font service): Bodoni Moda for headlines, the masthead and prices (its
// weight and optical size both move), Playfair Display for everything you read, all upright.
import '@fontsource-variable/bodoni-moda/standard.css';
import '@fontsource-variable/playfair-display/wght.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
