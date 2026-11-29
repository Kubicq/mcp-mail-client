import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';
import { getTheme, setTheme } from './theme.js';

setTheme(getTheme());

createRoot(document.getElementById('root')!).render(<App />);
